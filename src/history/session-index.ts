// The session index (the spec's "Storage" and "Tasks and sessions"): one row per pi session file, with how far its
// scan read, the session's project and the digest of what it did, for briefings. It is SQLite through Node's
// node:sqlite, in WAL mode so a briefing reads while a scan writes, and it holds no text but each session's line and
// its capped facts. Everything in it is read again from the session files, so a version of Castro that changes its
// shape starts it afresh.
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { SessionDigest } from "./session-facts.ts";

/** The shape of the index; another one is dropped and read again from the session files. */
const SCHEMA = "1";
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

export class SessionIndex {
	readonly #db: DatabaseSync;
	readonly #known: StatementSync;
	readonly #size: StatementSync;
	readonly #save: StatementSync;
	readonly #recent: StatementSync;
	readonly #files: StatementSync;
	readonly #forget: StatementSync;

	private constructor(db: DatabaseSync) {
		this.#db = db;
		this.#known = db.prepare("SELECT size, mtime, project, digest FROM sessions WHERE file = ?");
		this.#size = db.prepare("SELECT size FROM sessions WHERE file = ?");
		this.#save = db.prepare(
			`INSERT INTO sessions (file, id, project, active, something, size, mtime, digest)
			 VALUES (:file, :id, :project, :active, :something, :size, :mtime, :digest)
			 ON CONFLICT (file) DO UPDATE SET id = :id, project = :project, active = :active, something = :something,
			 size = :size, mtime = :mtime, digest = :digest`,
		);
		this.#files = db.prepare("SELECT file FROM sessions");
		this.#forget = db.prepare("DELETE FROM sessions WHERE file = ?");
		this.#recent = db.prepare(
			`SELECT file, id, project, active, digest FROM sessions
			 WHERE project = ? AND something = 1 AND id IS NOT NULL AND id != ?
			 ORDER BY active DESC LIMIT ?`,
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
			| { size: number; mtime: number; project: string | null; digest: string }
			| undefined;
		if (!row) return undefined;
		return {
			size: row.size,
			mtime: row.mtime,
			project: row.project ?? undefined,
			digest: JSON.parse(row.digest) as SessionDigest,
		};
	}

	/**
	 * Saves what a scan read of a file, unless another scan, as another agent's, saved it meanwhile: `base` is how far
	 * the index had read it as this scan began, or undefined if it had not. Says whether it saved.
	 */
	save(row: FileRow, base: number | undefined): boolean {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			const now = (this.#size.get(row.file) as { size: number } | undefined)?.size;
			if (now !== base) {
				this.#db.exec("ROLLBACK");
				return false;
			}
			this.#save.run({
				file: row.file,
				id: row.digest.id ?? null,
				project: row.project ?? null,
				active: row.digest.active ?? row.mtime,
				something: row.something ? 1 : 0,
				size: row.size,
				mtime: row.mtime,
				digest: JSON.stringify(row.digest),
			});
			this.#db.exec("COMMIT");
			return true;
		} catch (error) {
			if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	/** Forgets the sessions whose files are gone, as when you delete them. */
	forgetAllBut(files: ReadonlySet<string>): void {
		const gone = (this.#files.all() as { file: string }[]).filter((row) => !files.has(row.file));
		for (const { file } of gone) this.#forget.run(file);
	}

	/** The project's sessions that did something, the latest active first, but the one named. */
	recent(project: string, { exclude = "", limit }: { exclude?: string; limit: number }): IndexedSession[] {
		const rows = this.#recent.all(project, exclude, limit) as {
			file: string;
			id: string;
			project: string;
			active: number;
			digest: string;
		}[];
		return rows.map((row) => ({ ...row, digest: JSON.parse(row.digest) as SessionDigest }));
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
		db.exec(
			`CREATE TABLE sessions (
				file TEXT PRIMARY KEY,
				id TEXT,
				project TEXT,
				active INTEGER NOT NULL,
				something INTEGER NOT NULL,
				size INTEGER NOT NULL,
				mtime INTEGER NOT NULL,
				digest TEXT NOT NULL
			)`,
		);
		db.exec("CREATE INDEX sessions_by_project ON sessions (project, something, active)");
		db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(SCHEMA);
		db.exec("COMMIT");
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}
