// What a look is given to draw and what it draws: the page, which scrolls, the dock below it, with the message box or
// what takes its place, and a sheet that says what its design language is.
import type { Color } from "@earendil-works/pi-tui";
import type { Line, Row } from "./ink.ts";
import type { Motion } from "./motion.ts";
import type { Entry, Session, Tool } from "./session.ts";
import type { Tones } from "./tones.ts";

export interface Command {
	name: string;
	does: string;
}

export const COMMANDS: Command[] = [
	{ name: "model", does: "Pick a model and the account it runs on" },
	{ name: "task", does: "The project's open tasks" },
	{ name: "sessions", does: "Every open session, those that wait first" },
	{ name: "review", does: "What a turn, a session or a task changed" },
	{ name: "history", does: "Search what earlier sessions said and ran" },
	{ name: "usage", does: "What is left of every subscription" },
	{ name: "handoff", does: "Carry on in a fresh context" },
];

export interface ModelChoice {
	name: string;
	account: string;
	used: number;
	resets: string;
	note?: string;
}

export const MODELS: ModelChoice[] = [
	{ name: "claude-opus-5-6", account: "personal", used: 0.26, resets: "3h 48m", note: "this session's" },
	{ name: "claude-opus-5-6", account: "work", used: 0.91, resets: "41m" },
	{ name: "claude-sonnet-5-6", account: "personal", used: 0.26, resets: "3h 48m", note: "default" },
	{ name: "gpt-5.5-codex", account: "codex", used: 0.08, resets: "Thu 09:00" },
	{ name: "kimi-k3", account: "kimi", used: 0.44, resets: "Sat 12:00" },
];

export interface Choosing<T> {
	items: T[];
	at: number;
}

export interface View {
	width: number;
	height: number;
	now: number;
	tones: Tones;
	motion: Motion;
	session: Session;
	/** The message box's lines at a width, with the cursor. */
	input: (width: number) => Line[];
	/** The line of what is typed in the form, at a width. */
	typed: (width: number) => Line;
	/** What the empty message box suggests, if anything. */
	hint: string | undefined;
	queued: string[];
	menu: Choosing<Command> | undefined;
	picker: Choosing<ModelChoice> | undefined;
	model: number;
	/** The page of the look that has pages, if you turned to one. */
	leaf: string | undefined;
	turnTo: (leaf: string | undefined) => void;
	isOpen: (entry: Entry) => boolean;
	toggle: (entry: Entry) => void;
	/** Takes an answer of the form, by its row. */
	take: (row: number) => void;
	/** Takes a model. */
	choose: (row: number) => void;
	/** Opens the models to pick from. */
	pick: () => void;
	/** What a key does, for a click on what says it. */
	press: (key: string) => void;
}

export interface Look {
	name: string;
	/** What its order comes from, in a few words. */
	idea: string;
	page: (view: View) => Row[];
	dock: (view: View) => Row[];
	sheet: (view: View) => Row[];
	/** Whether the answers of the question you are at lie side by side. */
	sideways?: (view: View) => boolean;
	/** What Ctrl+T and Ctrl+O do, in a look where they do not open everything on the page. */
	turn?: (view: View, to: "thoughts" | "steps") => void;
}

const DOING: Record<Tool, string> = {
	read: "Reading",
	search: "Searching",
	edit: "Editing",
	write: "Writing",
	run: "Running",
};
const DID: Record<Tool, string> = { read: "Read", search: "Searched", edit: "Edited", write: "Wrote", run: "Ran" };

export const doing = (tool: Tool): string => DOING[tool];
export const did = (tool: Tool): string => DID[tool];

/** What the agent does now, in a few words. */
export function activity(session: Session): string {
	const live = session.live;
	if (session.form) return "Waiting for you";
	if (!live) return session.working ? "Working" : "";
	switch (live.kind) {
		case "thought":
			return "Thinking";
		case "say":
			return "Writing";
		case "step":
			return `${doing(live.tool)} ${live.target}`;
		default:
			return "Working";
	}
}

export function fuel(tones: Tones, share: number): Color {
	return share >= 0.85 ? tones.failed : share >= 0.6 ? tones.asks : tones.soft;
}

export const many = (count: number, name: string): string => `${count} ${name}${count === 1 ? "" : "s"}`;

/** What the first screen of a session knows of the project. */
export const HOME = {
	project: "harbor",
	branch: "sliding-limit",
	version: "castro 0.9.0",
	tasks: [
		{ name: "sliding-limit", done: 0, of: 4, goal: "The limit slides with the minute", when: "now" },
		{ name: "retry-after", done: 2, of: 5, goal: "Refused callers learn when to come back", when: "yesterday" },
		{ name: "docs-site", done: 4, of: 6, goal: "The README becomes a site", when: "4d ago" },
	],
	recent: [
		{ when: "17m", did: "Set Opus 5.6 as the default model" },
		{ when: "16h", did: "Explained the failing CI mails and fixed the flaky test" },
		{ when: "2d", did: "Released Harbor 1.4.0 with the new keys" },
	],
};

export const WORDMARK = ["▄▀▀ ▄▀▄ ▄▀▀ ▀█▀ █▀▄ ▄▀▄", "▀▄▄ █▀█ ▄▄▀  █  █▀▄ ▀▄▀"];
