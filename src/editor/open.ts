// What `castro editor <file>[:line[:column]]` and a link click open, and how (the spec's "Processes" and "Agent and
// editor"): a file Neovim can edit opens in the editor server at its line, a folder in the editor's file explorer, and
// any other file, such as an image or a PDF, in its default app through macOS's open.
import { execFile } from "node:child_process";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { EditorConnection } from "./rpc.ts";

const execFileAsync = promisify(execFile);

export interface OpenTarget {
	/** Absolute. */
	path: string;
	/** 1-based. */
	line?: number;
	/** 1-based, in characters. */
	column?: number;
}

/** What a path is to the editor: a folder, a file it can edit, which includes one not there yet, or another file. */
export type TargetKind = "folder" | "text" | "other";

const LOCATION = /^(.*?):(\d+)(?::(\d+))?$/;

/**
 * `<file>[:line[:column]]`, relative to a folder. A file whose own name ends like a location is taken as it is, so a
 * name with colons in it still opens.
 */
export function parseFileArgument(argument: string, cwd: string): OpenTarget {
	const whole = resolve(cwd, argument);
	const match = LOCATION.exec(argument);
	if (!match?.[1] || exists(whole)) return { path: whole };
	return { path: resolve(cwd, match[1]), ...location(match[2], match[3]) };
}

/** A line and column as written, leaving out what is not a positive number. */
export function location(line: string | undefined, column: string | undefined): Pick<OpenTarget, "line" | "column"> {
	const positive = (value: string | undefined) => {
		const number = Number(value);
		return Number.isSafeInteger(number) && number > 0 ? number : undefined;
	};
	const parsedLine = positive(line);
	const parsedColumn = parsedLine === undefined ? undefined : positive(column);
	return {
		...(parsedLine !== undefined && { line: parsedLine }),
		...(parsedColumn !== undefined && { column: parsedColumn }),
	};
}

function exists(path: string): boolean {
	try {
		statSync(path);
		return true;
	} catch {
		return false;
	}
}

/** How many bytes git reads to tell a binary file from text, by whether they hold a zero byte. */
const SNIFF_BYTES = 8000;

export function kindOf(path: string): TargetKind {
	let isFolder: boolean;
	try {
		isFolder = statSync(path).isDirectory();
	} catch {
		// Not there yet, as a file the agent is about to write: the editor opens it as a new file.
		return "text";
	}
	if (isFolder) return "folder";
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const buffer = Buffer.alloc(SNIFF_BYTES);
		const read = readSync(fd, buffer, 0, SNIFF_BYTES, 0);
		return buffer.subarray(0, read).includes(0) ? "other" : "text";
	} catch {
		// Unreadable here: the editor says why.
		return "text";
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** Opens a file in its default app, as Finder would. */
export async function openWithDefaultApp(path: string): Promise<void> {
	await execFileAsync("/usr/bin/open", [path], { timeout: 30_000 });
}

/** How long to wait for Neovim to leave insert, visual or command-line mode, which it does between requests. */
const MODE_TIMEOUT_MS = 2000;

/**
 * Opens a file at its line, or reveals a folder in the file explorer, in the editor server at a socket, after leaving
 * insert, visual or command-line mode in it, so what you were typing never takes the jump.
 */
export async function openInEditorServer(socket: string, target: OpenTarget, kind: "text" | "folder"): Promise<void> {
	const connection = await EditorConnection.connect(socket);
	try {
		await leaveToNormalMode(connection);
		if (kind === "folder") {
			await connection.request("nvim_exec_lua", ["require('castro.open').folder(...)", [target.path]]);
			return;
		}
		await connection.request("nvim_exec_lua", [
			"require('castro.open').file(...)",
			[target.path, target.line ?? null, target.column ?? null],
		]);
	} finally {
		await connection.close();
	}
}

/** A review of the agent's work, as nvim/lua/castro/review.lua opens it. */
export interface ReviewSpec {
	/** The checkout's root. */
	root: string;
	/** The session whose agent asked for it, which what you revert there is noted for. */
	session: string;
	/** What is reviewed, as your next message names it, such as the turn "Add the form". */
	label: string;
	/** The checkpoint it starts from. */
	base: string;
	/** The checkpoint it ends at, for an earlier turn, which it shows exactly; your files now otherwise. */
	to?: string;
	/** The untracked files the checkpoints left out, for their size. */
	leftOut: { path: string; size: number }[];
}

/** Opens a review in the editor server at a socket, in a tab page of its own. */
export async function openReviewInEditorServer(socket: string, review: ReviewSpec): Promise<void> {
	const connection = await EditorConnection.connect(socket);
	try {
		await leaveToNormalMode(connection);
		const opened = await connection.request("nvim_exec_lua", [
			"local ok, review = pcall(require, 'castro.review') if not ok then return false end review.open(...) return true",
			[
				{
					root: review.root,
					session: review.session,
					label: review.label,
					base: review.base,
					to: review.to ?? null,
					left_out: review.leftOut,
				},
			],
		]);
		if (opened !== true) {
			throw new Error(
				"This workspace's editor server runs a version of Castro without review; :CastroStop in the editor, and the next one runs the current version",
			);
		}
	} finally {
		await connection.close();
	}
}

/** A proposed edit of the agent's, as nvim/lua/castro/proposed_edit.lua opens it. */
export interface ProposedEditSpec {
	/** Your file, absolute. */
	path: string;
	/** The proposed edit's file, in the agent's temporary folder, which you change in the editor. */
	file: string;
	/** The file on the left: yours, or an empty one where yours is not there yet. */
	left: string;
	/** Your file as the agent names it. */
	shown: string;
	/** The pid of the agent that proposes it, which takes your answer to it from the editor. */
	agent: number;
}

/** Opens a proposed edit in the editor server at a socket, in a tab page of its own. */
export async function openProposedEditInEditorServer(socket: string, edit: ProposedEditSpec): Promise<void> {
	const connection = await EditorConnection.connect(socket);
	try {
		await leaveToNormalMode(connection);
		const opened = await connection.request("nvim_exec_lua", [
			"local ok, edits = pcall(require, 'castro.proposed_edit') if not ok then return false end edits.open(...) return true",
			[{ path: edit.path, file: edit.file, left: edit.left, shown: edit.shown, agent: edit.agent }],
		]);
		if (opened !== true) {
			throw new Error(
				"This workspace's editor server runs a version of Castro without proposed edits; :CastroStop in the editor, and the next one runs the current version",
			);
		}
	} finally {
		await connection.close();
	}
}

/**
 * Runs one of Castro's actions in the editor server at a socket, as a global shortcut's search opens its picker there,
 * leaving the mode it is in as the action needs to.
 */
export async function runEditorAction(socket: string, action: string): Promise<void> {
	const connection = await EditorConnection.connect(socket);
	try {
		const ran = await connection.request("nvim_exec_lua", [
			"local ok, actions = pcall(require, 'castro.actions') if not ok or not actions.has(...) then return false end actions.run(...) return true",
			[action],
		]);
		if (ran !== true) {
			throw new Error(
				`This workspace's editor server runs a version of Castro without the action ${action}; :CastroStop in the editor, and the next one runs the current version`,
			);
		}
	} finally {
		await connection.close();
	}
}

async function leaveToNormalMode(connection: EditorConnection): Promise<void> {
	const isNormal = async () => {
		const { mode } = await connection.request<{ mode: string }>("nvim_get_mode");
		return mode === "n" || mode === "nt";
	};
	if (await isNormal()) return;
	await connection.request("nvim_input", ["<C-\\><C-n>"]);
	const deadline = Date.now() + MODE_TIMEOUT_MS;
	while (!(await isNormal())) {
		if (Date.now() > deadline) return;
		await new Promise((done) => setTimeout(done, 20));
	}
}
