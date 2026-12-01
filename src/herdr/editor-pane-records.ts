// When herdr's server restarts, its panes come back as shells in their folders, while editor servers, being detached,
// keep running (the spec's "Processes"). So castro editor records each herdr pane it runs in, in
// ~/.castro/herdr/editor-panes, one file per pane, and forgets it when its editor quits; the herdr plugin's startup
// hook runs castro editor again in each recorded pane that came back as a shell, and leaves those whose castro editor
// still runs in them, as after herdr's live handoff. A record whose editor herdr ended, as when its pane closed, is forgotten
// once herdr no longer lists its pane, and the records of a herdr session that was deleted with it.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface EditorPaneRecord {
	/** The herdr server's socket, which names its session. */
	session: string;
	pane: string;
	/** The folder castro editor ran in. */
	cwd: string;
	/** Whether castro editor was the pane's own program, as in the plugin's editor pane, which closes when it quits. */
	ownsPane: boolean;
	/** The castro editor's process, which started before the record was written. */
	pid: number;
	/** When it was recorded, in milliseconds since the epoch. */
	at: number;
}

export function editorPaneRecordsDir(home: string = homedir()): string {
	return join(home, ".castro", "herdr", "editor-panes");
}

function recordFile(session: string, pane: string, home: string): string {
	const id = createHash("sha256").update(`${session}\0${pane}`).digest("hex").slice(0, 16);
	return join(editorPaneRecordsDir(home), `${id}.json`);
}

export function recordEditorPane(record: EditorPaneRecord, home: string = homedir()): void {
	const file = recordFile(record.session, record.pane, home);
	mkdirSync(editorPaneRecordsDir(home), { recursive: true });
	const temporary = `${file}.${process.pid}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(record, null, "\t")}\n`);
	renameSync(temporary, file);
}

/** Forgets a pane's record, if it is still the one given rather than one a later castro editor in the pane wrote. */
export function forgetEditorPane(record: EditorPaneRecord, home: string = homedir()): void {
	const file = recordFile(record.session, record.pane, home);
	const current = readRecord(file);
	if (current && current.at === record.at) rmSync(file, { force: true });
}

/** The panes of a herdr session that castro editor ran in, as recorded. */
export function editorPaneRecords(session: string, home: string = homedir()): EditorPaneRecord[] {
	return allRecords(home).filter((record) => record.session === session);
}

/**
 * Forgets the records of herdr sessions that are gone: a session's socket is in its folder, which herdr session delete
 * removes, and which stays while the session's server is stopped.
 */
export function forgetGoneSessions(home: string = homedir()): void {
	for (const record of allRecords(home)) {
		if (!existsSync(dirname(record.session))) forgetEditorPane(record, home);
	}
}

function allRecords(home: string): EditorPaneRecord[] {
	const dir = editorPaneRecordsDir(home);
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	return entries.filter((entry) => entry.endsWith(".json")).flatMap((entry) => readRecord(join(dir, entry)) ?? []);
}

function readRecord(file: string): EditorPaneRecord | undefined {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as EditorPaneRecord;
	} catch {
		return undefined;
	}
}
