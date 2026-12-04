// What an open session is doing, from pi's events (ADR-0023): working on a run, waiting for you to answer a question,
// idle until your next message, or idle after its last run failed; with one line of detail: what it does now, the
// question, why it failed, or the start of its last answer.
import { isAbsolute, relative, sep } from "node:path";
import type { SessionState } from "../sessions/open-sessions.ts";

const MAX_DETAIL = 160;

/** One line, at most MAX_DETAIL characters, of a text that may span many. */
export function oneLine(text: string, max = MAX_DETAIL): string {
	const line =
		text
			.split("\n")
			.map((part) => part.trim())
			.find(Boolean) ?? "";
	const flat = line.replace(/\s+/g, " ");
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function shortPath(path: unknown, cwd: string): string {
	if (typeof path !== "string") return "";
	if (!isAbsolute(path)) return path;
	const inside = relative(cwd, path);
	return inside && !inside.startsWith(`..${sep}`) && inside !== ".." ? inside : path;
}

/** What a tool call does, in a few words: `$ npm test`, `read src/app.ts`, `grep "TODO"`. */
export function describeToolCall(name: string, args: unknown, cwd: string): string {
	const input = (args ?? {}) as Record<string, unknown>;
	switch (name) {
		case "bash":
			return oneLine(`$ ${typeof input.command === "string" ? input.command : ""}`);
		case "read":
		case "edit":
		case "write":
		case "ls":
			return oneLine(`${name} ${shortPath(input.path, cwd)}`.trim());
		case "grep":
		case "find":
			return oneLine(`${name} ${typeof input.pattern === "string" ? JSON.stringify(input.pattern) : ""}`.trim());
		case "definition":
		case "usages":
			return oneLine(`${name} of ${typeof input.symbol === "string" ? input.symbol : "a symbol"}`);
		default:
			return name;
	}
}

export interface TrackedState {
	state: SessionState;
	since: number;
	detail?: string;
}

/** Markdown's marks for emphasis and code, which a line of detail shows as plain text. */
function plainText(markdown: string): string {
	return markdown
		.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/, "")
		.replace(/(\*\*|__|\*|_|~~|`+)(\S(?:.*?\S)?)\1/g, "$2")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

/**
 * The state an open session publishes, moved on by pi's events: what its runs make it, working, idle or failed, and a
 * question that waits on you over that, as long as it is open.
 */
export class SessionStateTracker {
	readonly #now: () => number;
	#base: TrackedState;
	#prompt: { since: number; title?: string } | undefined;
	/** How the run that ended last ended, until it settles. */
	#ended: { error?: string; aborted: boolean } | undefined;

	constructor(now: () => number = Date.now) {
		this.#now = now;
		this.#base = { state: "idle", since: now() };
	}

	get current(): TrackedState {
		const prompt = this.#prompt;
		return prompt ? { state: "waiting", since: prompt.since, detail: prompt.title } : this.#base;
	}

	#set(state: TrackedState["state"], detail?: string): void {
		const since = state === this.#base.state ? this.#base.since : this.#now();
		this.#base = { state, since, detail };
	}

	/** A session started, or replaced the last, working if pi is in a run. */
	started(idle: boolean): void {
		this.#prompt = undefined;
		this.#ended = undefined;
		this.#set(idle ? "idle" : "working");
	}

	runStarted(): void {
		this.#ended = undefined;
		this.#set("working");
	}

	toolStarted(description: string): void {
		if (this.#base.state === "working") this.#set("working", description);
	}

	/** The model answered, as text the session shows. */
	answered(text: string): void {
		const line = oneLine(plainText(text));
		if (line && this.#base.state === "working") this.#set("working", line);
	}

	runEnded(ended: { error?: string; aborted: boolean }): void {
		this.#ended = ended;
	}

	/** pi settled after a run, with no retry or queued message to come. */
	settled(aborted: boolean): void {
		const ended = this.#ended;
		this.#ended = undefined;
		const last = this.#base.state === "working" ? this.#base.detail : undefined;
		if (ended?.error && !aborted) this.#set("failed", oneLine(ended.error));
		else this.#set("idle", aborted || ended?.aborted ? "stopped" : last);
	}

	promptOpened(title: string | undefined): void {
		if (!this.#prompt) this.#prompt = { since: this.#now(), title: title ? oneLine(title) : undefined };
	}

	/** The question was answered or dismissed; a run under way, as when it asked from a tool, works on. */
	promptClosed(idle: boolean): void {
		this.#prompt = undefined;
		if (!idle && this.#base.state !== "working") this.#set("working");
	}
}
