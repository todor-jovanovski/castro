// The location line (CONTEXT.md, the spec's "Agent and editor"): one line at the end of a message you send, saying
// where you are in the editor. It is added only when it differs from the last one the session carried, which holds
// until the next, so the model never takes an old location for yours: closing the editor, or turning unfocused, is
// said once.
import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";

/** Where you are in the editor, as Casterm or the editor server (nvim/lua/castro/location.lua) pushes it. */
export interface EditorLocation {
	/** Absolute. */
	path: string;
	/** None in what has no lines, such as a picture. */
	line?: number;
	/** 1-based, in characters. */
	column?: number;
	/** The word under the cursor, without a selection. */
	word?: string;
	/** The lines a selection spans, with its text when it is within one line. */
	selection?: { from: number; to: number; text?: string };
	/** The file's errors. */
	errors: number;
}

/** What the editor says of where you are: whether one is open, and the location in the file you were in last. */
export interface EditorState {
	attached: boolean;
	location?: EditorLocation;
}

export const LOCATION_PREFIX = "Editor: ";

/** The lines that say there is no location to share, which only follow a location. */
const NO_LOCATION = new Set(["closed", "not shared", "no file open"].map((what) => `${LOCATION_PREFIX}${what}`));

/** A path as the location line and the status line write it: relative to the session's folder, or under ~. */
export function displayPath(path: string, cwd: string, home: string = homedir()): string {
	const inside = relative(cwd, path);
	if (inside && !inside.startsWith(`..${sep}`) && inside !== ".." && !isAbsolute(inside)) return inside;
	const underHome = relative(home, path);
	if (underHome && !underHome.startsWith(`..${sep}`) && underHome !== ".." && !isAbsolute(underHome)) {
		return `~/${underHome}`;
	}
	return path;
}

function plural(count: number, what: string): string {
	return `${count} ${what}${count === 1 ? "" : "s"}`;
}

/** The location itself, as `src/editor/rpc.ts:120:5 on "EditorConnection", lines 118-130 selected, 2 errors`. */
export function describeLocation(location: EditorLocation, cwd: string, home?: string): string {
	const { line, column, selection } = location;
	let text = `${displayPath(location.path, cwd, home)}${line ? `:${line}:${column ?? 1}` : ""}`;
	if (selection?.text !== undefined) text += `, selected ${JSON.stringify(selection.text)}`;
	else if (selection) {
		text +=
			selection.from === selection.to
				? `, line ${selection.from} selected`
				: `, lines ${selection.from}-${selection.to} selected`;
	} else if (location.word) text += ` on ${JSON.stringify(location.word)}`;
	if (location.errors > 0) text += `, ${plural(location.errors, "error")}`;
	return text;
}

/** The line that says where you are now, or that there is nothing to share. */
export function currentLine(state: EditorState | undefined, unfocused: boolean, cwd: string, home?: string): string {
	if (unfocused) return `${LOCATION_PREFIX}not shared`;
	if (!state?.attached) return `${LOCATION_PREFIX}closed`;
	if (!state.location) return `${LOCATION_PREFIX}no file open`;
	return `${LOCATION_PREFIX}${describeLocation(state.location, cwd, home)}`;
}

/**
 * The location line your next message carries, if any: where you are when that differs from the last line sent, and
 * that there is no location to share only right after a location, since before any there is none to correct.
 */
export function nextLocationLine(current: string, lastSent: string | undefined): string | undefined {
	if (current === lastSent) return undefined;
	if (NO_LOCATION.has(current)) return lastSent === undefined || NO_LOCATION.has(lastSent) ? undefined : current;
	return current;
}

/** The location line a message's text ends with, if it ends with one. */
export function trailingLocationLine(text: string): string | undefined {
	const start = text.lastIndexOf(`\n\n${LOCATION_PREFIX}`);
	if (start === -1) return undefined;
	const line = text.slice(start + 2);
	return line.includes("\n") ? undefined : line;
}

/** What the status line says: the location your next message would carry, or that you are unfocused. */
export function statusText(
	state: EditorState | undefined,
	unfocused: boolean,
	cwd: string,
	home?: string,
): string | undefined {
	if (unfocused) return "editor: unfocused";
	const location = state?.attached ? state.location : undefined;
	if (!location) return undefined;
	const { line, selection } = location;
	const lines = selection && selection.from !== selection.to ? `${selection.from}-${selection.to}` : line;
	return `editor: ${displayPath(location.path, cwd, home)}${lines ? `:${lines}` : ""}`;
}
