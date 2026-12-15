// How the debug tool's answers and the debugger's events read for the agent (docs/phase-4-plan.md's step 2): compact,
// one line a value, with paths relative to the session's folder, which the agent's pane links.
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateHead } from "@earendil-works/pi-coding-agent";
import { displayPath } from "./location-line.ts";

/** A value as the editor server gathers it (nvim/lua/castro/debug_values.lua). */
export interface DebugValue {
	name: string;
	value: string;
	type?: string;
	/** Its reference, for reading deeper while the app stays stopped. */
	ref?: number;
	children?: DebugValue[];
	/** How many of its children were left out. */
	more?: number;
	/** Why an expression has no value. */
	error?: string;
}

export interface DebugFrame {
	name: string;
	path?: string;
	line?: number;
}

export interface DebugPlace {
	path?: string;
	line?: number;
	/** The function's name. */
	name?: string;
	/** The line's text. */
	text?: string;
}

export interface DebugException {
	type?: string;
	message: string;
	unhandled: boolean;
}

interface Recorded {
	app: string;
	thread: number;
	place: DebugPlace;
	frames: DebugFrame[];
	values: DebugValue[];
	/** When, in milliseconds since the epoch. */
	at: number;
}

/** What the debugger tells an agent of its own accord (nvim/lua/castro/debug.lua). */
export type DebugEvent =
	| ({ kind: "hit"; probe: string; number: number; count?: number; last: boolean } & Recorded)
	| ({ kind: "exception"; exception: DebugException; number: number; count: number; last: boolean } & Recorded)
	| ({ kind: "paused"; reason: string; pause?: string; exception?: DebugException } & Recorded)
	| { kind: "gone"; mark: string; place: DebugPlace; why: string; at: number }
	| { kind: "detached"; app: string; why: string; at: number }
	/** A command under the debugger that the debugger cannot follow, which the agent stops. */
	| { kind: "run-stopped"; run: string; app: string; why: string; at: number };

/** The processes of a command under the debugger that the debugger followed (nvim/lua/castro/debug.lua). */
export interface RunFollowed {
	/** The processes the editor server attached to itself, as .NET test hosts and Python processes. */
	processes: { pid: number; kind: DebugTarget["kind"]; name: string; attached: boolean; error?: string }[];
	/** js-debug's names for the Node processes, as vitest.mjs [1234]. */
	node: string[];
	/** Why the Node processes ran without the debugger. */
	problem?: string;
}

export interface DebugTarget {
	pid: number;
	kind: "dotnet" | "node" | "browser" | "phone" | "python" | "go" | "native";
	state: "attaching" | "attached" | "failed" | "ended";
	error?: string;
}

export interface DebugAttachment {
	name: string;
	owner: string;
	targets: DebugTarget[];
	ended?: string;
}

export interface DebugMark {
	id: string;
	kind: "probe" | "pause";
	owner: string;
	place: DebugPlace;
	condition?: string;
	expressions?: string[];
	count?: number;
	hits: number;
	gone?: string;
	/** In how many debug sessions it is set, and how many of them verified it. */
	sessions: number;
	verified: number;
	pending: number;
	/** What the adapters said of it where they did not verify it. */
	messages: string[];
}

export interface DebugList {
	attachments: DebugAttachment[];
	/** The commands running under the debugger. */
	commands: { name: string; owner: string; processes: DebugTarget[]; node: string[] }[];
	marks: DebugMark[];
	breakpoints: { path: string; line: number; condition?: string; hitCondition?: string; logMessage?: string }[];
	stops: { app: string; owner?: string; reason: string; place: DebugPlace }[];
	exceptions: { owner: string; mode: string; count: number; recorded: number }[];
}

/** Where the answers' paths are relative to, and whose marks are the agent's own: those of its sessions. */
export interface FormatContext {
	cwd: string;
	sessions: ReadonlySet<string>;
	home?: string;
}

const LINE_CHARS = 1000;
const KINDS = {
	dotnet: ".NET",
	node: "Node",
	browser: "Chrome",
	phone: "MAUI app",
	python: "Python",
	go: "Go",
	native: "native",
} as const;
/** Types every value of its kind has, which say nothing. */
const PLAIN_TYPES = new Set(["Object", "object", "Array", "array"]);

function isIndex(name: string): boolean {
	return /^\[?\d+\]?$/.test(name);
}

function oneLine(text: string): string {
	const flat = text.replace(/\s*\n\s*/g, " ");
	return flat.length > LINE_CHARS ? `${flat.slice(0, LINE_CHARS)}…` : flat;
}

/** A value on one line: its members in braces, a collection's items in brackets, as deep as they were gathered. */
export function renderValue(value: DebugValue, refs: boolean): string {
	if (value.error) return `(${value.error})`;
	const ref = refs && value.ref ? ` #${value.ref}` : "";
	if (!value.children) return `${value.value}${ref}`;
	const indexed =
		value.children.length > 0 && value.children.every((child) => isIndex(child.name) || child.name === "length");
	const children = indexed ? value.children.filter((child) => child.name !== "length") : value.children;
	const items = children.map((child) =>
		indexed ? renderValue(child, refs) : `${child.name}: ${renderValue(child, refs)}`,
	);
	if (value.more) items.push(`… ${value.more} more`);
	const type = value.type && !PLAIN_TYPES.has(value.type) ? `${value.type} ` : "";
	return indexed ? `${type}[${items.join(", ")}]` : `${type}{${items.join(", ")}}`;
}

export function valueLines(values: DebugValue[], refs: boolean, indent = "  "): string[] {
	return values.map((value) => oneLine(`${indent}${value.name} = ${renderValue(value, refs)}`));
}

export function placeText(place: DebugPlace, context: FormatContext): string {
	if (!place.path) return place.name ?? "an unknown place";
	const at = `${displayPath(place.path, context.cwd, context.home)}${place.line ? `:${place.line}` : ""}`;
	return place.name ? `${at} in ${place.name}` : at;
}

function stackLine(frames: DebugFrame[], context: FormatContext): string {
	const shown = frames.map((frame) =>
		frame.path
			? `${frame.name} ${displayPath(frame.path, context.cwd, context.home)}${frame.line ? `:${frame.line}` : ""}`
			: frame.name,
	);
	return oneLine(`  stack: ${shown.join(" ← ")}`);
}

function clock(at: number): string {
	return new Date(at).toISOString().slice(11, 23);
}

function exceptionText(exception: DebugException): string {
	const type = exception.type ? `${exception.type}: ` : "";
	return `${type}${exception.message}${exception.unhandled ? " (unhandled)" : ""}`;
}

/** One event of the debugger's, as the agent reads it. */
export function eventLines(event: DebugEvent, context: FormatContext): string[] {
	switch (event.kind) {
		case "hit": {
			const of = event.count ? ` of ${event.count}` : "";
			const last = event.last ? "; it had its hits, so it is removed" : "";
			return [
				`Probe ${event.probe} hit ${event.number}${of} at ${placeText(event.place, context)}, ${clock(event.at)}, in ${event.app}${last}:`,
				...valueLines(event.values, false),
				stackLine(event.frames, context),
			];
		}
		case "exception": {
			const last = event.last ? "; that was the last it records" : "";
			return [
				`Exception ${event.number} of ${event.count}, ${exceptionText(event.exception)}, at ${placeText(event.place, context)}, ${clock(event.at)}, in ${event.app}${last}:`,
				...valueLines(event.values, false),
				stackLine(event.frames, context),
			];
		}
		case "paused": {
			const why = event.pause
				? `at pause ${event.pause}`
				: event.exception
					? `at ${exceptionText(event.exception)}`
					: `after a step (${event.reason})`;
			return [
				`${event.app} is paused ${why}, ${placeText(event.place, context)}, until you continue it:`,
				...valueLines(event.values, true),
				stackLine(event.frames, context),
			];
		}
		case "gone":
			return [
				`${event.mark}'s line is gone: ${event.why}; it was ${placeText(event.place, context)}: ${event.place.text ?? ""}`,
			];
		case "detached":
			return [`The debugger left ${event.app}: ${event.why}.`];
		case "run-stopped":
			return [`Castro stopped ${event.app}, which ran under the debugger: ${event.why}.`];
	}
}

/** How many of something, with its noun: 1 process, 3 processes. */
function count(number: number, one: string, many: string): string {
	return `${number} ${number === 1 ? one : many}`;
}

/** Names in a line, the first few of them. */
function someOf(names: string[], shown = 5): string {
	const more = names.length > shown ? `, and ${names.length - shown} more` : "";
	return `${names.slice(0, shown).join(", ")}${more}`;
}

/** Words in a list, as a sentence has them: one, one and two, or one, two and three. */
function listed(words: string[]): string {
	return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** Which processes of a command the debugger followed, after it ran. */
export function followedText(followed: RunFollowed): string {
	const attached = followed.processes.filter((process) => process.attached);
	const parts: string[] = [];
	for (const kind of new Set(attached.map((process) => process.kind))) {
		const ofKind = attached.filter((process) => process.kind === kind);
		const names = ofKind.map((process) => `${process.name} ${process.pid}`);
		parts.push(`${count(ofKind.length, `${KINDS[kind]} process`, `${KINDS[kind]} processes`)} (${someOf(names)})`);
	}
	if (followed.node.length > 0) {
		parts.push(`${count(followed.node.length, "Node process", "Node processes")} (${someOf(followed.node)})`);
	}
	const lines = [
		parts.length > 0
			? `The debugger followed ${listed(parts)}.`
			: "The debugger found no process in the command to follow.",
	];
	for (const process of followed.processes) {
		if (!process.attached && process.error) {
			lines.push(`It could not attach to ${process.name} ${process.pid}: ${process.error}.`);
		}
	}
	if (followed.problem) lines.push(`Its Node processes ran without the debugger: ${followed.problem}.`);
	return lines.join("\n");
}

/**
 * A command's output without what the debugger made its processes print: Node's notes as a debugger attaches and
 * detaches, and the error js-debug's bootloader prints in a Node process that cannot open an inspector, as
 * `node --test`'s own, whose test files run in processes that can.
 */
export function withoutDebuggerNoise(output: string): string {
	return output
		.replace(/^Error in the js-debug bootloader, please report to \S+: .*\n(?: {4}at .*\n?)*/gm, "")
		.replace(/^(?:Debugger attached\.|Waiting for the debugger to disconnect\.\.\.)\n/gm, "");
}

/** Events, cut to pi's output limits. */
export function eventsText(events: DebugEvent[], context: FormatContext): string {
	return limited(events.flatMap((event) => eventLines(event, context)).join("\n"));
}

/** Text cut to pi's output limits, its start kept, as the earliest events matter first. */
export function limited(text: string): string {
	const cut = truncateHead(text, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
	if (!cut.truncated) return text;
	return `${cut.content}\n[Cut to ${cut.outputLines} of ${cut.totalLines} lines.]`;
}

export function attachmentText(attachment: DebugAttachment): string {
	if (attachment.ended) return `${attachment.name}: ${attachment.ended}`;
	if (attachment.targets.length === 0) {
		return `${attachment.name}: no process the debugger attaches to runs in it yet; it attaches to one once it starts`;
	}
	const targets = attachment.targets.map((target) => {
		const state =
			target.state === "attached"
				? "attached"
				: target.state === "failed"
					? `not attached: ${target.error ?? "it failed"}`
					: target.state === "ended"
						? "ended; attaches again to the next"
						: "attaching";
		return `process ${target.pid} (${KINDS[target.kind]}) ${state}`;
	});
	return `${attachment.name}: ${targets.join(", ")}`;
}

/** A probe or pause, as list and the answers to setting one show it. */
export function markText(mark: DebugMark, context: FormatContext): string {
	const at = `${displayPath(mark.place.path ?? "?", context.cwd, context.home)}:${mark.place.line ?? "?"}`;
	const parts = [`${mark.id} ${at}: ${mark.place.text ?? ""}`];
	if (mark.condition) parts.push(`when ${mark.condition}`);
	if (mark.kind === "probe") {
		parts.push(mark.expressions?.length ? `records ${mark.expressions.join(", ")}` : "records the locals");
		parts.push(`${mark.hits}${mark.count ? ` of ${mark.count}` : ""} hits`);
	} else if (mark.hits > 0) {
		parts.push(`${mark.hits} stops`);
	}
	if (mark.gone) parts.push(`its line is gone: ${mark.gone}`);
	else if (mark.count && mark.hits >= mark.count) parts.push("removed after its hits");
	else if (mark.sessions === 0) parts.push("no debugger is attached yet");
	else if (mark.pending > 0) {
		const why = mark.messages.length > 0 ? `: ${mark.messages.join("; ")}` : "";
		parts.push(`set in ${mark.verified} of ${mark.sessions} debug sessions, pending in the rest${why}`);
	}
	if (!context.sessions.has(mark.owner)) parts.push("another session's");
	return parts.join(", ");
}

export function listText(list: DebugList, context: FormatContext): string {
	const lines: string[] = [];
	lines.push(list.attachments.length > 0 ? "Attached:" : "The debugger is attached to nothing.");
	for (const attachment of list.attachments) lines.push(`  ${attachmentText(attachment)}`);
	if (list.commands.length > 0) lines.push("Commands under the debugger:");
	for (const command of list.commands) {
		const followed = [
			...command.processes.map((target) => `process ${target.pid} (${KINDS[target.kind]}) ${target.state}`),
			...(command.node.length > 0 ? [count(command.node.length, "Node process", "Node processes")] : []),
		];
		const whose = context.sessions.has(command.owner) ? "" : ", another session's";
		lines.push(`  ${command.name}: ${followed.length > 0 ? followed.join(", ") : "nothing followed yet"}${whose}`);
	}
	const probes = list.marks.filter((mark) => mark.kind === "probe");
	const pauses = list.marks.filter((mark) => mark.kind === "pause");
	if (probes.length > 0) lines.push("Probes:", ...probes.map((mark) => `  ${markText(mark, context)}`));
	if (pauses.length > 0) lines.push("Pauses:", ...pauses.map((mark) => `  ${markText(mark, context)}`));
	for (const recording of list.exceptions) {
		const whose = context.sessions.has(recording.owner) ? "" : ", another session's";
		lines.push(`Recording exceptions ${recording.mode}: ${recording.recorded} of ${recording.count}${whose}`);
	}
	if (list.breakpoints.length > 0) {
		lines.push("The user's breakpoints:");
		for (const bp of list.breakpoints) {
			const extra = [
				bp.condition && `when ${bp.condition}`,
				bp.hitCondition && `hit ${bp.hitCondition}`,
				bp.logMessage && `logs ${bp.logMessage}`,
			].filter(Boolean);
			lines.push(
				`  ${displayPath(bp.path, context.cwd, context.home)}:${bp.line}${extra.length ? ` (${extra.join(", ")})` : ""}`,
			);
		}
	}
	for (const stop of list.stops) {
		const whose =
			stop.reason === "yours"
				? "for the user"
				: stop.owner && context.sessions.has(stop.owner)
					? "for you"
					: "for another session";
		lines.push(`Stopped ${whose}: ${stop.app} at ${placeText(stop.place, context)}`);
	}
	return limited(lines.join("\n"));
}
