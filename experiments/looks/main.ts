// Lamplight, the look of Castro's terminal UI, to press keys in while it is worked out, beside its first version:
// node experiments/looks/main.ts
// Both draw the same session, which a scene plays, on the terminal UI library Castro is built on. Shift+Tab goes to the
// other at any moment. The two looks it was picked from, Ledger and Stage, are in commit 1187e2f.
import { spawnSync } from "node:child_process";
import {
	decodePrintableKey,
	Editor,
	getTerminalColorMode,
	isKeyRelease,
	matchesKey,
	ProcessTerminal,
	ScrollView,
	type TerminalColors,
	TuiAltScreen,
	type TuiMouseEvent,
	VStack,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { beside, between, cut, type Piece, type Row, run, type Side, sideAt, toText, wordsIn } from "./ink.ts";
import { lamplight } from "./lamplight.ts";
import { lamplightFirst } from "./lamplight-first.ts";
import { COMMANDS, HOME, type Look, MODELS, type View } from "./look.ts";
import { FRAME_MS, Motion } from "./motion.ts";
import { carryOn, FIRST_PROMPT, nothingMore, SECOND_PROMPT, shipping, sliding, standing } from "./scenes.ts";
import { type Entry, Session } from "./session.ts";
import { tonesOf } from "./tones.ts";

const LOOKS: Look[] = [lamplight, lamplightFirst];

const terminal = new ProcessTerminal();
const mode = getTerminalColorMode();
const session = new Session([sliding, shipping, nothingMore], standing);
const motion = new Motion();
motion.still = process.argv.includes("--still");

const wanted = process.argv
	.slice(2)
	.find((arg) => !arg.startsWith("--"))
	?.toLowerCase();
let at = Math.max(
	0,
	LOOKS.findIndex((look) => wanted && look.name.toLowerCase().startsWith(wanted)),
);
let reading = false;
let reported: TerminalColors = {};
let tones = tonesOf(reported);
const opened = new Map<string, boolean>();
const all = { thought: false, step: false };
const queued: string[] = [];
let menuAt = 0;
let picking: number | undefined;
let model = 0;
let task: number | undefined;
let pointer: View["pointer"];
const [name = ""] = spawnSync("git", ["config", "user.name"], { encoding: "utf8" }).stdout?.match(/\p{L}+/u) ?? [];
const you = name ? name.charAt(0).toUpperCase() + name.slice(1) : undefined;

const look = (): Look => LOOKS[at] as Look;

/** What is copied of the first version's page, whose lines do not say what in them is a mark: all but its gutter. */
const plain = (line: string) => line.replace(/^(?: ?[▎◆◇●│] | {3})/, "");

const tui = new TuiAltScreen(terminal, false, undefined, {
	copyOnSelect: true,
	copySelection: async (text) => {
		const lines = look() === lamplightFirst ? text.split("\n").map(plain) : text.split("\n");
		// A line with nothing but marks leaves an empty one.
		const copied = lines.join("\n").replace(/\n{3,}/g, "\n\n");
		terminal.write(`\x1b]52;c;${Buffer.from(copied).toString("base64")}\x07`);
		return true;
	},
});
const editor = new Editor(tui, {
	borderColor: (text) => text,
	selectList: {
		selectedPrefix: (text) => text,
		selectedText: (text) => text,
		description: (text) => text,
		scrollInfo: (text) => text,
		noMatch: (text) => text,
	},
});

const hint = (): string | undefined => {
	if (editor.getText() !== "" || session.working) return undefined;
	const chosen = task === undefined ? undefined : HOME.tasks[task];
	return chosen ? carryOn(chosen.name) : [FIRST_PROMPT, SECOND_PROMPT][session.played];
};

const menu = () => {
	const typed = editor.getText();
	if (!/^\/\S*$/.test(typed) || session.form) return undefined;
	const items = COMMANDS.filter((command) => command.name.startsWith(typed.slice(1).toLowerCase()));
	return items.length > 0 ? { items, at: Math.min(menuAt, items.length - 1) } : undefined;
};

const key = (entry: Entry) => `${look().name}:${entry.id}`;

function view(width: number): View {
	return {
		width,
		height: terminal.rows,
		room: scroll.viewportHeight,
		now: performance.now(),
		tones,
		motion,
		session,
		input: (room) => {
			const lines = editor.render(room).slice(1, -1);
			return lines.map((line) => [{ t: line, raw: room }]);
		},
		typed: (room) => {
			const line = session.form?.writing?.input.render(room)[0] ?? "";
			return [{ t: line, raw: room }];
		},
		hint: hint(),
		writing: editor.getText() !== "" || picking !== undefined,
		task,
		goToTask: (to) => {
			task = to;
		},
		pointer,
		you,
		queued,
		menu: menu(),
		picker: picking === undefined ? undefined : { items: MODELS, at: picking },
		model,
		isOpen: (entry) =>
			opened.get(key(entry)) ?? (entry.kind === "thought" ? all.thought : entry.kind === "step" ? all.step : false),
		toggle: (entry) => {
			const now = opened.get(key(entry)) ?? (entry.kind === "thought" ? all.thought : all.step);
			opened.set(key(entry), !now);
		},
		take: (row) => session.form?.take(row, session.form.question?.several),
		choose: (row) => choose(row),
	};
}

function choose(row: number): void {
	if (picking === undefined) return;
	model = row;
	picking = undefined;
}

/** The side of a change that a selection began on, and so stays on. */
let side: Side = "is";

/** A part of the screen drawn by the look, whose rows know what a click on them does. */
class Part {
	#rows: Row[] = [];
	readonly #draw: (view: View) => Row[];

	constructor(draw: (view: View) => Row[]) {
		this.#draw = draw;
	}

	render(width: number): string[] {
		this.#rows = this.#draw(view(width));
		return this.#rows.map((row) => toText(cut(row.line, width), mode));
	}

	get height(): number {
		return this.#rows.length;
	}

	/** From where to where the words of a row go. */
	words(row: number): { from: number; to: number } | undefined {
		const line = this.#rows[row]?.line;
		return line && wordsIn(line, side);
	}

	handleMouse(event: TuiMouseEvent) {
		if (event.type === "press") side = sideAt(this.#rows[event.y]?.line ?? [], event.x);
		if (event.type === "move" && this === page) {
			pointer = { column: event.x, line: event.y, at: performance.now() };
			wake();
		}
		if (event.type !== "click" || event.button !== "left") return undefined;
		const act = this.#rows[event.y]?.act;
		if (!act) return undefined;
		act(event.x);
		wake();
		return { handled: true };
	}

	invalidate(): void {}
}

/** Above every look, and no part of any: which one this is, and the keys of the mockup. */
class Bar {
	#press: ((column: number) => void) | undefined;

	render(width: number): string[] {
		const { ground, text, muted, faint } = tones;
		const names = beside(
			LOOKS.map((each, index) => {
				const name = ` ${index + 1} ${each.name} `;
				return {
					line: [index === at ? run(name, ground, { bg: muted, bold: true }) : run(name, muted)],
					act: () => go(index),
				};
			}),
		);
		this.#press = names.act;
		const key = (name: string, does: string, rank: number): Piece => ({
			line: [run(name, text), run(` ${does}  `, faint)],
			rank,
		});
		const keys = [
			key("⇧⇥", "next look", 1),
			key("?", reading ? "back" : "its language", 3),
			key("⌃N", "skip ahead", 4),
			key("⌃R", "again", 5),
			key("⌃C", "quit", 2),
		];
		return [toText(between([{ line: [run(" "), ...names.line], rank: 0 }], keys, width), mode)];
	}

	handleMouse(event: TuiMouseEvent) {
		if (event.type !== "click" || event.button !== "left") return undefined;
		this.#press?.(event.x - 1);
		return { handled: true };
	}

	invalidate(): void {}
}

function go(index: number): void {
	at = (index + LOOKS.length) % LOOKS.length;
	if (reading) read(true);
	wake();
	tui.requestRender();
}

const page = new Part((view) => (reading ? look().sheet(view) : look().page(view)));
const dock = new Part((view) => look().dock(view));
const scroll = new ScrollView(page, { follow: "end", primary: true, scrollbar: "auto" });

interface Selection {
	start: { row: number; scrollView?: ScrollView };
}
interface Selecting {
	getSelectionBounds: () => Selection | undefined;
	getSelectionColumns: (
		line: string,
		row: number,
		selection: Selection,
		from?: number,
		to?: number,
	) => { start: number; end: number };
}

/** A selection takes words alone: what it shows and what it copies both go by the columns this gives for a line. */
function selectWords(screen: Selecting): void {
	const columnsOf = screen.getSelectionColumns.bind(screen);
	screen.getSelectionColumns = (line, row, selection, from = 0, to = visibleWidth(line)) => {
		// Rows count from the top of the screen as it is drawn, and in the page from its first line as it is copied.
		const start = screen.getSelectionBounds()?.start ?? selection.start;
		const at = row - selection.start.row + start.row;
		const words = start.scrollView ? page.words(at) : dock.words(at - (terminal.rows - dock.height));
		return columnsOf(line, row, selection, Math.max(from, words?.from ?? 0), Math.min(to, words?.to ?? to));
	};
}
selectWords(tui as unknown as Selecting);

/** Opens the page with the look's language, or goes back to the session. */
function read(open: boolean): void {
	reading = open;
	if (open) scroll.scrollTo(0, { disableFollow: true });
	else scroll.scrollToEnd();
}

function send(text: string): void {
	const prompt = text.trim();
	editor.setText("");
	if (prompt === "") return;
	read(false);
	task = undefined;
	if (session.working) queued.push(prompt);
	else session.send(prompt);
	wake();
}

editor.onSubmit = (text) => send(text === "" ? (hint() ?? "") : text);
editor.onChange = () => {
	menuAt = 0;
	task = undefined;
	wake();
};

let moving = false;
let last = performance.now();
let awake = 0;

function wake(ms = 600): void {
	awake = Math.max(awake, performance.now() + ms);
	if (moving) return;
	moving = true;
	setTimeout(frame, 0);
}

function frame(): void {
	const now = performance.now();
	session.tick(Math.min(120, now - last));
	last = now;
	const { pace } = motion;
	motion.begin(now);
	if (!session.working && queued.length > 0) session.send(queued.shift() as string);
	tui.requestRender();
	const busy = session.working || session.toast !== undefined || now < awake || reading;
	moving = busy || motion.moving;
	if (moving) setTimeout(frame, busy ? FRAME_MS : pace);
}

function onInput(data: string): { consume: true } | undefined {
	wake();
	const done = { consume: true } as const;
	// A terminal that speaks kitty's keyboard protocol also says when a key is let go.
	if (isKeyRelease(data)) return done;
	if (matchesKey(data, "ctrl+c") || matchesKey(data, "ctrl+d")) {
		tui.stop({ preserveScreen: false });
		process.exit(0);
	}
	if (matchesKey(data, "shift+tab")) {
		go(at + 1);
		return done;
	}
	if (matchesKey(data, "ctrl+r")) {
		session.restart();
		task = undefined;
		queued.length = 0;
		opened.clear();
		motion.forget("");
		read(false);
		return done;
	}
	if (matchesKey(data, "ctrl+n")) {
		if (session.working) session.skip();
		else if (hint()) send(hint() as string);
		return done;
	}
	if (matchesKey(data, "ctrl+t") || matchesKey(data, "ctrl+o")) {
		const kind = matchesKey(data, "ctrl+t") ? "thought" : "step";
		all[kind] = !all[kind];
		opened.clear();
		return done;
	}
	const isFree = editor.getText() === "" && !session.form?.writing && picking === undefined;
	if (isFree && (decodePrintableKey(data) ?? data) === "?") {
		read(!reading);
		return done;
	}
	if (session.form) {
		// The page still scrolls while you are asked.
		if (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) return undefined;
		session.form.key(data);
		return done;
	}
	if (picking !== undefined) {
		if (matchesKey(data, "up")) picking = (picking + MODELS.length - 1) % MODELS.length;
		else if (matchesKey(data, "down")) picking = (picking + 1) % MODELS.length;
		else if (matchesKey(data, "enter")) choose(picking);
		else if (matchesKey(data, "escape")) picking = undefined;
		return done;
	}
	const open = menu();
	if (open) {
		if (matchesKey(data, "up") || matchesKey(data, "down")) {
			menuAt = (open.at + (matchesKey(data, "down") ? 1 : open.items.length - 1)) % open.items.length;
			return done;
		}
		if (matchesKey(data, "enter") || matchesKey(data, "tab")) {
			const command = open.items[open.at];
			editor.setText("");
			if (command?.name === "model") picking = model;
			else session.toast = { from: `/${command?.name}`, text: "is not part of the mockup; /model is", at: last };
			return done;
		}
		if (matchesKey(data, "escape")) {
			editor.setText("");
			return done;
		}
	}
	if (session.turns.length === 0 && look().offersTasks && editor.getText() === "") {
		const last = HOME.tasks.length - 1;
		if (matchesKey(data, "down")) {
			task = task === undefined || task === last ? 0 : task + 1;
			return done;
		}
		if (matchesKey(data, "up")) {
			task = task === undefined ? last : task === 0 ? last : task - 1;
			return done;
		}
	}
	if (matchesKey(data, "escape")) {
		if (reading) read(false);
		else if (session.working) session.stop();
		else task = undefined;
		return done;
	}
	if (matchesKey(data, "enter") && editor.getText() === "" && hint()) {
		send(hint() as string);
		return done;
	}
	return undefined;
}
tui.addInputListener(onInput);

async function readColors(): Promise<void> {
	const take = (colors: TerminalColors) => {
		reported = { ...reported, ...colors };
		tones = tonesOf(reported);
		tui.requestRender();
	};
	take(await tui.queryTerminalColors({ timeoutMs: 200, onLateReply: take }).catch(() => ({})));
}

tui.setLayoutRoot(
	new VStack([
		{ component: new Bar(), basis: 1, grow: 0, shrink: 0 },
		{ component: scroll, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: dock, basis: "auto", grow: 0, shrink: 0, minSize: 1 },
	]),
);
tui.start();
tui.setFocus(editor);
tui.setTerminalColorSchemeNotifications(true);
tui.onTerminalColorSchemeChange(() => void readColors());
await readColors();
wake(2000);
