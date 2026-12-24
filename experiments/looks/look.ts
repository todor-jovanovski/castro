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
	/** How many lines of the page show. */
	room: number;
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
	/** Whether something is written in the message box, or being picked in it. */
	writing: boolean;
	/** The task you are on before the first message, if you went to one. */
	task: number | undefined;
	goToTask: (task: number) => void;
	/** Where the pointer last was on the page, and when. */
	pointer: { column: number; line: number; at: number } | undefined;
	/** Your first name. */
	you: string | undefined;
	queued: string[];
	menu: Choosing<Command> | undefined;
	picker: Choosing<ModelChoice> | undefined;
	model: number;
	isOpen: (entry: Entry) => boolean;
	toggle: (entry: Entry) => void;
	/** Takes an answer of the form, by its row. */
	take: (row: number) => void;
	/** Takes a model. */
	choose: (row: number) => void;
}

export interface Look {
	name: string;
	/** Whether ↑ and ↓ go to the open tasks before the first message. */
	offersTasks?: boolean;
	/** What its order comes from, in a few words. */
	idea: string;
	page: (view: View) => Row[];
	dock: (view: View) => Row[];
	sheet: (view: View) => Row[];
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
