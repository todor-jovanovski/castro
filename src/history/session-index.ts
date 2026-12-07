// The session index (the spec's "Storage", "Session history" and "Tasks and sessions"): one row per pi session file,
// with how far its scan read, the session's project and the digest of what it did, for briefings; and the history
// index, the words of each entry its history searches, by where the entry is in its file. It is SQLite through Node's
// node:sqlite, in WAL mode so a search reads while a scan writes. The words are a full-text index that keeps no text,
// as a match's snippet is read from its session file, and the index holds no other text but each session's line and
// its capped facts. Everything in it is read again from the session files, so a version of Castro that changes its
// shape starts it afresh.
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { SessionDigest } from "./session-facts.ts";

/** The shape of the index; another one is dropped and read again from the session files. */
const SCHEMA = "2";
/** How long a write waits for another process's to end, as two agents' scans may meet. */
const BUSY_TIMEOUT_MS = 30_000;
/** SQLite's codes for a file that is damaged, or no database at all. */
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

export function sessionIndexFile(home: string = homedir()): string {
	return join(home, ".castro", "session-index.db");
}

/** What the index knows of a session file. */
export interface IndexedFile {
	/** How many bytes of the file the scan has read, up to its last whole line. */
	size: number;
	mtime: number;
	project?: string;
	digest: SessionDigest;
	/** Whether the words of what the scan read are in the history index, as they are for a session in its months. */
	words: boolean;
}

export interface IndexedSession {
	file: string;
	id: string;
	project: string;
	active: number;
	digest: SessionDigest;
}

export interface FileRow extends IndexedFile {
	file: string;
	/** Whether the session did something a briefing names. */
	something: boolean;
}

/** The words of one entry of a session, and where the entry is in its file. */
export interface EntryWords {
	/** pi's id of the entry. */
	entry?: string;
	offset: number;
	length: number;
	time: number;
	text: string;
}

/** Where a match is: an entry of a session. */
export interface EntryPlace {
	entry?: string;
	offset: number;
	length: number;
	time: number;
}

/** A session with matches, how many, and when the latest was written. */
export interface SessionMatches extends IndexedSession {
	num: number;
	count: number;
	latest: number;
}

export interface SearchScope {
	/** The project's sessions only; every project's when undefined. */
	project?: string;
	/** A session left out, by its id, as the one searching. */
	exclude?: string;
	/** One session only, by its file. */
	file?: string;
}

interface SessionRowData {
	num: number;
	file: string;
	id: string;
	project: string;
	active: number;
	digest: string;
}

function session<T extends SessionRowData>(row: T): Omit<T, "digest"> & { digest: SessionDigest } {
	return { ...row, digest: JSON.parse(row.digest) as SessionDigest };
}

export class SessionIndex {
	readonly #db: DatabaseSync;
	readonly #known: StatementSync;
	readonly #size: StatementSync;
	readonly #save: StatementSync;
	readonly #recent: StatementSync;
	readonly #files: StatementSync;
	readonly #forget: StatementSync;
	readonly #dropEntries: StatementSync;
	readonly #dropWords: StatementSync;
	readonly #noWords: StatementSync;
	readonly #addEntry: StatementSync;
	readonly #addWords: StatementSync;
	readonly #search: StatementSync;
	readonly #count: StatementSync;
	readonly #matches: StatementSync;
	readonly #byId: StatementSync;
	readonly #byFile: StatementSync;

	private constructor(db: DatabaseSync) {
		this.#db = db;
		this.#known = db.prepare("SELECT size, mtime, project, digest, searchable FROM sessions WHERE file = ?");
		this.#size = db.prepare("SELECT size FROM sessions WHERE file = ?");
		this.#save = db.prepare(
			`INSERT INTO sessions (file, id, project, active, something, size, mtime, digest, searchable)
			 VALUES (:file, :id, :project, :active, :something, :size, :mtime, :digest, :searchable)
			 ON CONFLICT (file) DO UPDATE SET id = :id, project = :project, active = :active, something = :something,
			 size = :size, mtime = :mtime, digest = :digest, searchable = :searchable
			 RETURNING num`,
		);
		this.#files = db.prepare("SELECT file FROM sessions");
		this.#forget = db.prepare("DELETE FROM sessions WHERE file = ?");
		this.#dropWords = db.prepare(
			"DELETE FROM words WHERE rowid IN (SELECT num FROM entries WHERE session = (SELECT num FROM sessions WHERE file = ?))",
		);
		this.#dropEntries = db.prepare("DELETE FROM entries WHERE session = (SELECT num FROM sessions WHERE file = ?)");
		this.#noWords = db.prepare("UPDATE sessions SET searchable = 0 WHERE file = ?");
		this.#addEntry = db.prepare(
			"INSERT INTO entries (session, entry, offset, length, time) VALUES (?, ?, ?, ?, ?) RETURNING num",
		);
		this.#addWords = db.prepare("INSERT INTO words (rowid, text) VALUES (?, ?)");
		this.#recent = db.prepare(
			`SELECT file, id, project, active, digest FROM sessions
			 WHERE project = ? AND something = 1 AND id IS NOT NULL AND id != ?
			 ORDER BY active DESC LIMIT ?`,
		);
		const scoped = `words MATCH :match AND s.id IS NOT NULL AND s.project IS NOT NULL
			AND (:project IS NULL OR s.project = :project) AND s.id != :exclude AND (:file IS NULL OR s.file = :file)`;
		this.#search = db.prepare(
			`SELECT s.num, s.file, s.id, s.project, s.active, s.digest, count(*) AS count, max(e.time) AS latest
			 FROM words JOIN entries e ON e.num = words.rowid JOIN sessions s ON s.num = e.session
			 WHERE ${scoped} GROUP BY s.num ORDER BY latest DESC LIMIT :limit`,
		);
		this.#count = db.prepare(
			`SELECT count(DISTINCT s.num) AS count
			 FROM words JOIN entries e ON e.num = words.rowid JOIN sessions s ON s.num = e.session WHERE ${scoped}`,
		);
		this.#matches = db.prepare(
			`SELECT e.entry, e.offset, e.length, e.time FROM words JOIN entries e ON e.num = words.rowid
			 WHERE words MATCH ? AND e.session = ? ORDER BY e.time DESC, e.offset DESC LIMIT ?`,
		);
		this.#byId = db.prepare(
			`SELECT num, file, id, project, active, digest FROM sessions
			 WHERE substr(id, 1, length(:id)) = :id AND project IS NOT NULL ORDER BY active DESC LIMIT 2`,
		);
		this.#byFile = db.prepare(
			"SELECT num, file, id, project, active, digest FROM sessions WHERE file = ? AND id IS NOT NULL AND project IS NOT NULL",
		);
	}

	/** Opens the index, starting it afresh when its file is damaged, as everything in it is read again from the files. */
	static open(home: string = homedir()): SessionIndex {
		const file = sessionIndexFile(home);
		mkdirSync(dirname(file), { recursive: true });
		try {
			return SessionIndex.#open(file);
		} catch (error) {
			const code = (error as { errcode?: number }).errcode;
			if (code !== SQLITE_CORRUPT && code !== SQLITE_NOTADB) throw error;
			for (const suffix of ["", "-wal", "-shm"]) rmSync(`${file}${suffix}`, { force: true });
			return SessionIndex.#open(file);
		}
	}

	static #open(file: string): SessionIndex {
		const db = new DatabaseSync(file);
		try {
			db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
			db.exec("PRAGMA journal_mode = WAL");
			db.exec("PRAGMA synchronous = NORMAL");
			migrate(db);
			return new SessionIndex(db);
		} catch (error) {
			db.close();
			throw error;
		}
	}

	close(): void {
		this.#db.close();
	}

	known(file: string): IndexedFile | undefined {
		const row = this.#known.get(file) as
			| { size: number; mtime: number; project: string | null; digest: string; searchable: number }
			| undefined;
		if (!row) return undefined;
		return {
			size: row.size,
			mtime: row.mtime,
			project: row.project ?? undefined,
			digest: JSON.parse(row.digest) as SessionDigest,
			words: row.searchable === 1,
		};
	}

	/**
	 * Saves what a scan read of a file, unless another scan, as another agent's, saved it meanwhile: `base` is how far
	 * the index had read it as this scan began, or undefined if it had not. The words it read go after those the index
	 * has of the file, or in their place when the scan read it from its start; a row without words drops them. Says
	 * whether it saved.
	 */
	save(row: FileRow, base: number | undefined, words: { fresh: boolean; entries: readonly EntryWords[] }): boolean {
		return this.#write(() => {
			const now = (this.#size.get(row.file) as { size: number } | undefined)?.size;
			if (now !== base) return false;
			if (words.fresh || !row.words) this.#drop(row.file);
			const { num } = this.#save.get({
				file: row.file,
				id: row.digest.id ?? null,
				project: row.project ?? null,
				active: row.digest.active ?? row.mtime,
				something: row.something ? 1 : 0,
				size: row.size,
				mtime: row.mtime,
				digest: JSON.stringify(row.digest),
				searchable: row.words ? 1 : 0,
			}) as { num: number };
			if (row.words) {
				for (const entry of words.entries) {
					const added = this.#addEntry.get(num, entry.entry ?? null, entry.offset, entry.length, entry.time) as {
						num: number;
					};
					this.#addWords.run(added.num, entry.text);
				}
			}
			return true;
		});
	}

	/** Drops a file's words from the history index, as for a session past the months it keeps. */
	dropWords(file: string): void {
		this.#write(() => {
			this.#drop(file);
			this.#noWords.run(file);
			return true;
		});
	}

	/** Forgets a session file, with its words. */
	forget(file: string): void {
		this.#write(() => {
			this.#drop(file);
			this.#forget.run(file);
			return true;
		});
	}

	/** Forgets the sessions whose files are gone, as when you delete them. */
	forgetAllBut(files: ReadonlySet<string>): void {
		const gone = (this.#files.all() as { file: string }[]).filter((row) => !files.has(row.file));
		for (const { file } of gone) this.forget(file);
	}

	/** The project's sessions that did something, the latest active first, but the one named. */
	recent(project: string, { exclude = "", limit }: { exclude?: string; limit: number }): IndexedSession[] {
		const rows = this.#recent.all(project, exclude, limit) as unknown as SessionRowData[];
		return rows.map(session);
	}

	/** The sessions with entries that match, the one with the latest match first. */
	searchSessions(match: string, scope: SearchScope, limit: number): SessionMatches[] {
		const rows = this.#search.all({ ...this.#scope(match, scope), limit }) as unknown as (SessionRowData & {
			count: number;
			latest: number;
		})[];
		return rows.map(session);
	}

	/** How many sessions have entries that match. */
	countSessions(match: string, scope: SearchScope): number {
		return (this.#count.get(this.#scope(match, scope)) as { count: number }).count;
	}

	/** A session's entries that match, the latest first. */
	sessionMatches(match: string, session: number, limit: number): EntryPlace[] {
		const rows = this.#matches.all(match, session, limit) as {
			entry: string | null;
			offset: number;
			length: number;
			time: number;
		}[];
		return rows.map(({ entry, ...place }) => ({ ...place, ...(entry ? { entry } : {}) }));
	}

	/** The sessions whose ids begin so, the latest active first, at most two, which tells whether it is ambiguous. */
	sessionsById(id: string): (IndexedSession & { num: number })[] {
		return (this.#byId.all({ id }) as unknown as SessionRowData[]).map(session);
	}

	sessionByFile(file: string): (IndexedSession & { num: number }) | undefined {
		const row = this.#byFile.get(file) as SessionRowData | undefined;
		return row ? session(row) : undefined;
	}

	#scope(match: string, scope: SearchScope): Record<string, string | null> {
		return { match, project: scope.project ?? null, exclude: scope.exclude ?? "", file: scope.file ?? null };
	}

	#drop(file: string): void {
		this.#dropWords.run(file);
		this.#dropEntries.run(file);
	}

	#write(write: () => boolean): boolean {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const done = write();
			this.#db.exec(done ? "COMMIT" : "ROLLBACK");
			return done;
		} catch (error) {
			if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
			throw error;
		}
	}
}

function migrate(db: DatabaseSync): void {
	db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
	const schema = (db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string } | undefined)
		?.value;
	if (schema === SCHEMA) return;
	db.exec("BEGIN IMMEDIATE");
	try {
		db.exec("DROP TABLE IF EXISTS sessions");
		db.exec("DROP TABLE IF EXISTS entries");
		db.exec("DROP TABLE IF EXISTS words");
		db.exec(
			`CREATE TABLE sessions (
				num INTEGER PRIMARY KEY,
				file TEXT NOT NULL UNIQUE,
				id TEXT,
				project TEXT,
				active INTEGER NOT NULL,
				something INTEGER NOT NULL,
				size INTEGER NOT NULL,
				mtime INTEGER NOT NULL,
				digest TEXT NOT NULL,
				searchable INTEGER NOT NULL
			)`,
		);
		db.exec("CREATE INDEX sessions_by_project ON sessions (project, something, active)");
		db.exec("CREATE INDEX sessions_by_id ON sessions (id)");
		db.exec(
			`CREATE TABLE entries (
				num INTEGER PRIMARY KEY,
				session INTEGER NOT NULL,
				entry TEXT,
				offset INTEGER NOT NULL,
				length INTEGER NOT NULL,
				time INTEGER NOT NULL
			)`,
		);
		db.exec("CREATE INDEX entries_by_session ON entries (session)");
		// Contentless, so it keeps only the words; contentless_delete lets a session's words be dropped by their rows.
		db.exec(
			`CREATE VIRTUAL TABLE words USING fts5(text, content = '', contentless_delete = 1,
			 tokenize = 'porter unicode61 remove_diacritics 2')`,
		);
		db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(SCHEMA);
		db.exec("COMMIT");
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}
