// How each thing that happens in a session looks on the page (Lamplight, ADR-0028): what you say lies in a light of its
// own, and the lamp stands by what the agent says. What it does in between is darker: a thought leans, and is the
// headline of the steps under it; a step is what it did in blue, to what in gray, lit and with a mark while it goes on,
// and after that with one only if it failed or changed something; a change stands beside what was, and a turn ends in a
// thin rule.
import {
	type AssistantMessageComponent,
	type BashExecutionComponent,
	type BranchSummaryMessageComponent,
	type CompactionSummaryMessageComponent,
	getLanguageFromPath,
	highlightCode,
	type SkillInvocationMessageComponent,
	type ToolExecutionComponent,
	type UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { type Markdown, stripTerminalSequences } from "@earendil-works/pi-tui";
import { changeLines, counted, type DiffLine, parseDiff } from "../../tui/change.ts";
import {
	blank,
	cut,
	folded,
	followed,
	fromText,
	type Line,
	mark,
	plain,
	type Row,
	raw,
	row,
	run,
	textOf,
	width,
	words,
	wrapped,
} from "../../tui/ink.ts";
import { comingOut, hanging, inLight, ramp, shimmering } from "../../tui/light.ts";
import { Prose } from "../../tui/prose.ts";
import { shellLine } from "../../tui/shell.ts";
import { mixed, type Tones } from "../../tui/tones.ts";
import { rejectedWith } from "../file-tools.ts";
import { linked, linkedTo } from "../links.ts";
import { trailingLocationLine } from "../location-line.ts";
import type { Note } from "./noted.ts";
import { burning, GUTTER, goneDark, many, marked, measure, Part, partId, rowsOf, under, type View } from "./part.ts";
import { type AssistantMessage, dataOf } from "./pi-screen.ts";
import { pictureLines } from "./pictures.ts";
import {
	type CommandOutput,
	commandOutput,
	hasWords,
	isCommand,
	outputOf,
	type StepWords,
	statusOf,
	wordsOf,
} from "./step-words.ts";
import { type Block, blocksOf, lasted, notesOf, type ThoughtClock, type Note as ThoughtNote } from "./thoughts.ts";

/** How many lines of a thought are lit while it is thought. */
const LANTERN = 3;
/** The most lines a step is said in: one that needs more is cut short between its words, and says how many are left. */
const HEAD_LINES = 2;
/** The most letters of it that are laid out while it is cut short. */
const HEAD_LETTERS = 4000;
const DIFF_LINES = 12;
const FILE_LINES = 5;
/** How many lines show of what goes on, and of what failed. */
const LIVE_LINES = 4;
const FAILED_LINES = 6;
/** The most lines one line of a failure's output goes on for. */
const FAILED_FOLDS = 3;
const SHELL_LINES = 20;
/** What pi's tools fail with where you stopped them. */
const STOPPED = /^\s*(?:Operation|Command) aborted\s*$/;

const highlight = (code: string, lang: string | undefined) => highlightCode(code, lang);

function proseOf(view: View, text: string, more: Partial<ConstructorParameters<typeof Prose>[1]> = {}): Prose {
	const { paint, resolveLink, showLinkUrls } = view;
	return new Prose(text, { paint, highlight, resolveLink, showLinkUrls, ...more });
}

/** Markdown on the page that is drawn again only for what changed in it. */
class Text {
	#prose: Prose | undefined;
	#for: { paint: View["paint"]; generation: number } | undefined;
	#text = "";

	lines(
		view: View,
		text: string,
		width: number,
		more: () => Partial<ConstructorParameters<typeof Prose>[1]>,
	): string[] {
		if (!this.#prose || this.#for?.paint !== view.paint || this.#for.generation !== view.generation) {
			this.#prose = proseOf(view, text, more());
			this.#for = { paint: view.paint, generation: view.generation };
		} else if (text !== this.#text) this.#prose.setText(text);
		this.#text = text;
		return this.#prose.lines(width);
	}
}

/** Tells whether something is another object than it was, as a number that counts up. */
class Changes {
	#last: unknown;
	#count = 0;

	of(value: unknown): number {
		if (value !== this.#last) {
			this.#last = value;
			this.#count++;
		}
		return this.#count;
	}
}

/** What you said. It lies in a light of its own, which falls from the bar before it. */
export class YouPart extends Part {
	readonly #data: ReturnType<typeof dataOf.user>;
	readonly #text = new Text();
	readonly #id = partId();

	constructor(component: UserMessageComponent) {
		super();
		this.#data = dataOf.user(component);
	}

	protected key(): string {
		return this.#data.text;
	}

	protected rows(view: View): Row[] {
		const { tones } = view.paint;
		const { messageId, timestamp } = this.#data;
		// One that was said just now arrives; those of a session that is opened again are simply there.
		const isNew = messageId === undefined;
		const arrived = isNew ? view.motion.settled(`you:${this.#id}`, this.#id, 900, true) : 1;
		const bar = ramp(tones.text, tones.accent)(arrived);
		const light = (share: number) => mixed(tones.ground, tones.accent, share * (1 + 1.2 * (1 - arrived)));
		const location = trailingLocationLine(this.#data.text);
		const said = location ? this.#data.text.slice(0, -location.length).trimEnd() : this.#data.text;
		const lines = this.#text
			.lines(view, said, measure(view.width), () => ({
				isTyped: true,
				transform: view.transform("user", () => false, { messageId, timestamp }),
			}))
			.map(fromText);
		if (lines.length === 0) lines.push([]);
		const barred = lines.map((line) => [mark("▌", bar), mark(" "), ...line]);
		// The light goes on past the words, and just ends where the page does.
		const rows = inLight(barred, light, 0.3, 0.16).map((line) => row(cut([mark(" "), ...line], view.width, "")));
		// Where you were in the editor goes with it, but is not what you said.
		if (location)
			rows.push(row(under(linked([run(location.replace(/^Editor: /, "in the editor: "), tones.faint)], view.link))));
		return rows;
	}
}

const slanted = (line: Line): Line => line.map((one) => ({ ...one, italic: true }));

/** What the agent thinks and says between its steps. */
export class AssistantPart extends Part {
	readonly #data: ReturnType<typeof dataOf.assistant>;
	readonly #clock: ThoughtClock;
	readonly #id = partId();
	readonly #messages = new Changes();
	readonly #texts = new Map<string, Text>();
	/** The lines of a thought's paragraphs that are written, which the lantern shows the last of. */
	readonly #written = new Map<string, { width: number; paint: View["paint"]; lines: Line[] }>();
	/** Whether the turn's end says that it was stopped, so the message need not. */
	isStopTold = false;
	#endsInThought = false;

	constructor(component: AssistantMessageComponent, clock: ThoughtClock) {
		super();
		this.#data = dataOf.assistant(component);
		this.#clock = clock;
	}

	get message(): AssistantMessage | undefined {
		return this.#data.lastMessage;
	}

	get isLive(): boolean {
		return this.#data.isStreaming;
	}

	protected key(): string {
		const { lastMessage, isStreaming, hideThinkingBlock, thinkingVisibilityOverrides } = this.#data;
		// One that is over is another only as another object.
		const said = isStreaming
			? (lastMessage?.content ?? []).map((content) =>
					content.type === "text"
						? content.text.length
						: content.type === "thinking"
							? `t${content.thinking.length}`
							: "c",
				)
			: this.#messages.of(lastMessage);
		const open =
			thinkingVisibilityOverrides.size === 0
				? ""
				: [...thinkingVisibilityOverrides].map(([at, hidden]) => `${at}${hidden ? "-" : "+"}`);
		return `${said}|${isStreaming}|${hideThinkingBlock}|${open}|${lastMessage?.stopReason}|${this.isStopTold}`;
	}

	#text(name: string): Text {
		let text = this.#texts.get(name);
		if (!text) {
			text = new Text();
			this.#texts.set(name, text);
		}
		return text;
	}

	/** Whether the last it shows is a thought that is over and not opened. */
	override get isHeadline(): boolean {
		return this.#endsInThought;
	}

	#isOpen(run: number): boolean {
		return !(this.#data.thinkingVisibilityOverrides.get(run) ?? this.#data.hideThinkingBlock);
	}

	protected rows(view: View): Row[] {
		const message = this.message;
		if (!message) return [];
		const { tones } = view.paint;
		const rows: Row[] = [];
		const blocks = blocksOf(message);
		blocks.forEach((block, index) => {
			if (block.kind === "call") return;
			const isLive = this.isLive && index === blocks.length - 1;
			this.#endsInThought = block.kind === "thought" && !isLive && !this.#isOpen(block.run);
			const drawn =
				block.kind === "thought"
					? this.#thought(view, message, block, isLive)
					: this.#say(view, block.text, index, isLive);
			if (rows.length > 0 && drawn.length > 0) rows.push(blank());
			rows.push(...drawn);
		});
		const ended = this.#ended(message, tones, measure(view.width));
		if (rows.length > 0 && ended.length > 0) rows.push(blank());
		return [...rows, ...ended];
	}

	/** How a message ended that did not come to its end. */
	#ended(message: AssistantMessage, tones: Tones, most: number): Row[] {
		const hasCalls = message.content.some(({ type }) => type === "toolCall");
		const says =
			message.stopReason === "length"
				? "The answer was cut off, as it reached the most a model may write at once."
				: message.stopReason === "error" && !hasCalls
					? message.errorMessage || "The model failed without saying why."
					: undefined;
		if (says) {
			const lines = wrapped([run(plain(says.replace(/\n+/g, " ")), tones.failed)], most);
			return lines.map((line, at) => row(at === 0 ? marked([run("●", tones.failed)], line) : under(line)));
		}
		if (message.stopReason === "aborted" && !hasCalls && !this.isStopTold)
			return [row(under([run("stopped", tones.faint)]))];
		return [];
	}

	#say(view: View, text: string, index: number, isLive: boolean): Row[] {
		const { tones } = view.paint;
		const { messageId, timestamp } = this.#data;
		// Code and tables may be as wide as the page; prose keeps its measure.
		const lines: Line[] = this.#text(`say:${index}`)
			.lines(view, text, view.width - 5, () => ({
				transform: view.transform("assistant", () => this.#data.isStreaming, { messageId, timestamp }),
			}))
			.map((line) => [raw(line)]);
		const last = isLive ? lines.pop() : undefined;
		if (last) lines.push(...comingOut([fromText(textOf(last))], tones.line, tones.text));
		return rowsOf(lines.map((line, at) => (at === 0 ? marked([run("◆", tones.lamp)], line) : under(line))));
	}

	#thought(view: View, message: AssistantMessage, block: Block & { kind: "thought" }, isLive: boolean): Row[] {
		const { motion, paint } = view;
		const { tones } = paint;
		const isOpen = this.#isOpen(block.run);
		const notes = notesOf(isLive ? block.text.replace(/\*+$/, "") : block.text);
		const time = this.#clock.timeOf(message.timestamp, block.run, block.text);
		const act = () => {
			this.#data.thinkingVisibilityOverrides.set(block.run, isOpen);
		};
		const name = `thought:${this.#id}:${block.run}`;
		const lit = Math.round(motion.glide(`lantern:${name}`, isLive ? LANTERN : 0, 260));
		if (isLive) {
			motion.flow();
			const last = notes.at(-1);
			const title = last?.named && !isOpen ? last.title : "Thinking";
			const flame = run("◇", ramp(tones.faint, tones.works)(0.35 + 0.65 * motion.breath()));
			const head = shimmering(plain(title), motion, tones.muted, tones.text);
			if (isOpen) {
				if (time) head.push(run(`  ${lasted(time.total)}`, tones.faint));
				return [row(marked([flame], head), act), ...this.#opened(view, block, notes, time?.notes, true)];
			}
			motion.settled(name, true, 900);
			const tail = this.#tail(view, block, notes);
			const inks = [tones.soft, tones.muted, tones.faint];
			const lantern = comingOut(tail, tones.line, tones.soft).map((line, index) => {
				const ink = inks[tail.length - 1 - index] ?? tones.faint;
				return slanted(index === tail.length - 1 ? line : line.map((one) => ({ ...one, fg: ink })));
			});
			return [row(marked([flame], head), act), ...rowsOf(hanging(lantern, burning(tones)), act)];
		}
		const ember = run("◇", goneDark(view, name, false, tones.works, tones.muted));
		const gist = plain(notes.findLast((note) => note.named)?.title ?? notes[0]?.title ?? "");
		if (isOpen || gist === "") {
			const head = marked([ember], [run(time ? `Thought for ${lasted(time.total)}` : "Thought", tones.muted)]);
			return [row(head, act), ...(isOpen ? this.#opened(view, block, notes, time?.notes, false) : [])];
		}
		const says = run(gist, mixed(tones.soft, tones.muted, 0.5), { italic: true });
		const took = time ? run(`  ${lasted(time.total)}`, tones.faint) : run("");
		// What is wider than the page is read as prose is.
		const isWide = width([says, took]) > view.width - GUTTER - 2;
		const lines = isWide ? wrapped([says, took], measure(view.width)) : [[says, took]];
		const rows = lines.map((line, at) => row(at === 0 ? marked([ember], line) : under(line), act));
		if (lit > 0) {
			for (const line of this.#tail(view, block, notes).slice(-lit))
				rows.push(row(under(slanted(line.map((one) => ({ ...one, fg: tones.line }))))));
		}
		return rows;
	}

	/** The last lines of a thought, of which those of its paragraphs that are over stay where they are. */
	#tail(view: View, block: Block & { kind: "thought" }, notes: ThoughtNote[]): Line[] {
		const { tones } = view.paint;
		const most = measure(view.width);
		const lines: Line[] = [];
		const paragraphs = notes.flatMap((note) => note.text.split(/\n{2,}/)).filter((each) => each.trim());
		for (let at = paragraphs.length - 1; at >= 0 && lines.length < LANTERN; at--) {
			const isLast = at === paragraphs.length - 1;
			const key = `${block.run}:${at}`;
			const known = this.#written.get(key);
			let drawn = known?.width === most && known.paint === view.paint && !isLast ? known.lines : undefined;
			if (!drawn) {
				drawn = (paragraphs[at] ?? "")
					.split("\n")
					.flatMap((line) => wrapped(words(plain(line), tones.soft, tones.soft), most));
				if (!isLast) this.#written.set(key, { width: most, paint: view.paint, lines: drawn });
			}
			lines.unshift(...drawn);
		}
		return lines.slice(-LANTERN);
	}

	/** A thought in full: under each of its notes how long it took, on the thread, which is its time. */
	#opened(
		view: View,
		block: Block & { kind: "thought" },
		notes: ThoughtNote[],
		times: number[] | undefined,
		isLive: boolean,
	): Row[] {
		const { tones } = view.paint;
		const { messageId, timestamp } = this.#data;
		const lines: Line[] = [];
		const knots = new Map<number, string>();
		notes.forEach((note, index) => {
			const isLast = index === notes.length - 1;
			if (index > 0) lines.push([]);
			if (note.named) lines.push([run(plain(note.title), tones.soft, { bold: true })]);
			const text = note.text
				? this.#text(`note:${block.run}:${index}`)
						.lines(view, note.text.trim(), measure(view.width), () => ({
							isThought: true,
							transform: view.transform("assistant-thinking", () => this.#data.isStreaming, { messageId, timestamp }),
						}))
						.map((line): Line => [raw(line)])
				: [];
			const last = isLive && isLast ? text.pop() : undefined;
			lines.push(...text, ...(last ? comingOut([fromText(textOf(last))], tones.line, tones.muted) : []));
			const took = times?.[index];
			if (notes.length === 1 || took === undefined) return;
			knots.set(lines.length, isLast ? "╰╴" : "├╴");
			lines.push([mark(lasted(took), tones.faint)]);
		});
		const falls = isLive ? burning(tones) : ramp(tones.faint, tones.line);
		return rowsOf(hanging(lines, falls, knots));
	}
}

/** How much text there is in some arguments, by which more of them is known to have come. */
function sizeOf(value: unknown): number {
	if (typeof value === "string") return value.length;
	if (Array.isArray(value)) return value.reduce((sum: number, each) => sum + 1 + sizeOf(each), 0);
	if (typeof value === "object" && value !== null) return sizeOf(Object.values(value));
	return 1;
}

/** A thing the agent does: one line with a mark, whose light tells how it stands, and what belongs to it below. */
export class StepPart extends Part {
	readonly #tool: ReturnType<typeof dataOf.tool>;
	readonly #id = partId();
	readonly #given = new Changes();
	readonly #results = new Changes();
	#began: number | undefined;
	#isAlone = false;
	#diff: { of: string; lines: DiffLine[] } | undefined;
	#code: { of: string; lines: Line[] } | undefined;

	constructor(component: ToolExecutionComponent) {
		super();
		this.#tool = dataOf.tool(component);
	}

	get isLive(): boolean {
		return this.#tool.isPartial;
	}

	/** One with nothing below what it did. */
	override get isQuiet(): boolean {
		return this.#isAlone;
	}

	get doing(): string {
		return statusOf(this.#tool);
	}

	/** What it changed in how many lines, once it is over. */
	get changed(): { path: string; added: number; removed: number } | undefined {
		const { isPartial, result } = this.#tool;
		if (isPartial || result?.isError) return undefined;
		const { kind, file } = wordsOf(this.#tool);
		if (kind !== "change" || !file) return undefined;
		return { path: file.path, ...this.#counts() };
	}

	protected key(): string {
		const { args, result, isPartial, executionStarted, expanded, imageComponents } = this.#tool;
		// The arguments grow while the model writes them, and are one object from then on.
		const given = isPartial ? sizeOf(args) : `=${this.#given.of(args)}`;
		return `${given}|${this.#results.of(result)}|${isPartial}|${executionStarted}|${expanded}|${imageComponents.length}`;
	}

	/** The lines a change changed, as pi's result has them. */
	#changes(): DiffLine[] {
		const diff = (this.#tool.result?.details as { diff?: string } | undefined)?.diff ?? "";
		if (this.#diff?.of !== diff) this.#diff = { of: diff, lines: parseDiff(diff) };
		return this.#diff.lines;
	}

	#counts(): { added: number; removed: number } {
		if (this.#tool.toolName !== "write") return counted(this.#changes());
		return { added: contentLines(this.#tool.args?.content).length, removed: 0 };
	}

	protected rows(view: View): Row[] {
		const tool = this.#tool;
		const { motion, paint } = view;
		const { tones } = paint;
		const { now } = motion;
		const isLive = tool.isPartial;
		const step = wordsOf(tool);
		const isUndone = !isLive && tool.result?.isError === true;
		// An edit you rejected did not fail: it is as you had it.
		const rejected = isUndone && step.kind === "change" ? rejectedWith(outputOf(tool.result)) : undefined;
		const isStopped = isUndone && step.kind !== "run" && STOPPED.test(outputOf(tool.result));
		const isFailed = isUndone && rejected === undefined && !isStopped;
		const isChange = step.kind === "change";
		const isRun = step.kind === "run";
		const command = isRun ? commandOutput(tool.result, !isLive) : undefined;
		if (isLive) {
			motion.flow();
			if (tool.executionStarted) this.#began ??= now;
		}
		const act = () => tool.setExpanded(!tool.expanded);
		// What only looked around goes dark; a change lasts, so its mark stays lit, and so does that of what failed.
		const rest = isFailed ? tones.failed : isChange && !isUndone ? mixed(tones.line, tones.done, 0.7) : tones.line;
		const name = `step:${this.#id}`;
		const flash = isFailed ? tones.failed : isUndone ? tones.asks : tones.done;
		const ember = isLive ? tones.works : goneDark(view, name, false, flash, rest);
		// What is over and left nothing to look at needs no mark, once the light on it has gone.
		const isOut = !isLive && ember === tones.line;
		const light = isLive
			? run("●", ramp(tones.line, tones.works)(0.25 + 0.75 * motion.breath(1400)))
			: run(isOut ? " " : "●", ember);
		if (isLive) motion.settled(name, true, 900);
		const took = isLive ? (this.#began === undefined ? 0 : now - this.#began) : (tool.result?.durationMs ?? 0);

		const says: Line[] = [];
		if (isLive && took > 1000) says.push([run(lasted(took), tones.faint)]);
		if (!isLive && isChange && !isUndone) {
			const { added, removed } = this.#counts();
			says.push([
				...(added || !removed ? [run(`+${added}`, tones.done)] : []),
				...(added && removed ? [run(" ")] : []),
				...(removed ? [run(`−${removed}`, tones.failed)] : []),
			]);
		}
		const figure = isRun
			? command?.figure
			: isFailed
				? "failed"
				: isStopped
					? "stopped"
					: isUndone
						? "you rejected it"
						: step.figure;
		// What a command came to is told apart from how many lines it has itself.
		if (!isLive && figure)
			says.push([run(`${isRun ? "→ " : ""}${plain(figure)}`, isFailed ? tones.failed : tones.faint)]);
		if (!isLive && isRun && took > 900) says.push([run(lasted(took), tones.faint)]);
		const [first = [], ...others] = this.#named(view, step, says, isLive, isChange, isUndone);

		const falls = isLive
			? burning(tones)
			: isFailed
				? ramp(mixed(tones.line, tones.failed, 0.8), mixed(tones.line, tones.failed, 0.25))
				: isChange && !isUndone
					? ramp(mixed(tones.line, tones.done, 0.6), tones.line)
					: ramp(tones.faint, tones.line);
		const { lines, isBeside } = isStopped
			? { lines: [] }
			: rejected === undefined
				? this.#body(view, step, command, falls, isFailed)
				: { lines: rejected ? wrapped([run(`“${plain(rejected)}”`, tones.accent)], measure(view.width) - 1) : [] };
		const body = lines.map((line): Line => [mark(" "), ...line]);
		// Beside each other, what is now hangs on the light between both sides, and what was stays in the dark.
		const gutter = isBeside ? ramp(tones.line, mixed(tones.line, tones.ground, 0.4)) : falls;
		// Its line and what hangs below it are on one thread, which a line alone needs none of.
		const below = body.length > 0 ? hanging([...others, ...body], gutter) : others.map((line) => under(line));
		const rows = [marked([light], first), ...below].map((line) => row(cut(line, view.width - 1), act));
		const pictures = tool.imageComponents
			.map((picture) => pictureLines(picture, view.width - 5))
			.filter((lines) => lines.length > 0);
		rows.push(...pictures.flatMap((lines) => [blank(), ...lines.map((line) => row([mark("   "), raw(line, 0)]))]));
		this.#isAlone = body.length === 0 && pictures.length === 0;
		return rows;
	}

	/** What it does and to what, and what came of it: whole where it is open or short, and else how many lines are left. */
	#named(
		view: View,
		step: StepWords,
		says: readonly Line[],
		isLive: boolean,
		isChange: boolean,
		isUndone: boolean,
	): Line[] {
		const { expanded: isOpen } = this.#tool;
		const room = view.width - GUTTER - 1;
		const isShell = step.kind === "run";
		const [said = "", ...rest] = step.target?.split("\n") ?? [];
		const whole = plain(said);
		const target = isOpen ? whole : whole.slice(0, HEAD_LETTERS);
		const lines = folded(this.#head(view, step, target, isLive, isChange, isUndone), room, { isShell });
		if (isOpen) return followed(lines, says, room);
		const further = Math.ceil((whole.length - target.length) / room) + (isShell ? rest.length : 0);
		const after = (left: number): readonly Line[] =>
			left > 0 ? [[run(`and ${many(left, "more line")}`, view.paint.tones.faint)], ...says] : says;
		if (lines.length <= HEAD_LINES) return followed(lines, after(further), room);
		const left = lines.length - HEAD_LINES + further;
		const last = lines[HEAD_LINES - 1] as Line;
		// The last line that shows makes room for what is said after it.
		const taken = after(left + 1).reduce((sum, line) => sum + 2 + width(line), 0);
		const kept = folded(last, Math.max(Math.floor(room / 2), room - taken), { isShell });
		const shown = [...lines.slice(0, HEAD_LINES - 1), kept[0] as Line];
		return followed(shown, after(left + (kept.length > 1 ? 1 : 0)), room);
	}

	#head(view: View, step: StepWords, target: string, isLive: boolean, isChange: boolean, isUndone: boolean): Line {
		const { paint, link } = view;
		const { tones } = paint;
		const drawn = this.#foreignHead(view);
		if (drawn) return drawn;
		// What goes on now is lit, and goes dark once it is over.
		const [act, given, between] = isLive
			? [tones.works, tones.soft, tones.muted]
			: [tones.acts, tones.muted, tones.faint];
		if (step.kind === "run") {
			const command = shellLine(target || "…", { program: act, rest: given, between });
			return [mark("$ ", act), ...(isLive ? command : linked(command, link))];
		}
		const within = step.within ?? [];
		if (isLive) {
			const where = within.length > 0 ? ` in ${within.map(({ name }) => name).join(", ")}` : "";
			return [run(step.doing, act), run(target ? ` ${target}${where}` : " …", given)];
		}
		const verb = isChange && !isUndone ? mixed(tones.muted, tones.done, 0.6) : act;
		const named = run(target, isChange ? tones.text : tones.soft);
		return [
			run(`${isUndone ? step.doing : step.did}${target ? " " : ""}`, verb),
			...(target ? [step.file ? linkedTo(named, step.file.path, step.file.line) : named] : []),
			...within.flatMap(({ name, path }, at) => {
				const place = run(plain(name), tones.soft);
				return [run(at === 0 ? " in " : ", ", tones.muted), path ? linkedTo(place, path) : place];
			}),
		];
	}

	/** The line an extension draws for its own tool's call. */
	#foreignHead(view: View): Line | undefined {
		const tool = this.#tool;
		if (hasWords(tool.toolName) || isCommand(tool.toolName) || !tool.toolDefinition?.renderCall) return undefined;
		if (tool.argsPending) tool.updateDisplay();
		const lines = tool.callRendererComponent?.render(Math.max(20, view.width - 8)) ?? [];
		const first = lines.map((line) => line.trimEnd()).find((line) => stripTerminalSequences(line).trim() !== "");
		return first === undefined ? undefined : linked(trimmed(fromText(first)), view.link);
	}

	/** What a step shows below its line: what it changed, what it says or, once you open it, what it found. */
	#body(
		view: View,
		step: StepWords,
		command: CommandOutput | undefined,
		thread: (share: number) => Tones["line"],
		isFailed: boolean,
	): { lines: Line[]; isBeside?: boolean } {
		const { paint, link } = view;
		const { tones } = paint;
		const tool = this.#tool;
		const { isPartial: isLive, expanded: isOpen } = tool;
		const room = view.width - 6;
		const all = Number.POSITIVE_INFINITY;
		const more = (count: number) => `${many(count, "more line")}  ${view.key("app.tools.expand")}`;
		if (step.kind === "run") {
			const lines: Line[] = [];
			if (isOpen) {
				const [, ...rest] = step.target?.split("\n") ?? [];
				for (const line of rest) lines.push(...folded([run(plain(line), tones.soft)], room, { isShell: true }));
				if (rest.length > 0 && command?.text) lines.push([]);
			}
			lines.push(...this.#output(view, command?.text ?? "", isFailed, isLive || isFailed));
			if (isOpen && command?.log) lines.push([], linked([run(`All of it is in ${command.log}`, tones.faint)], link));
			return { lines };
		}
		if (isFailed) return { lines: this.#failure(view, outputOf(tool.result).trim()) };
		if (step.kind === "change") {
			const path = step.file?.path ?? "";
			const drawing = { tones, thread, room, more, most: isOpen ? all : DIFF_LINES };
			if (isLive) return { lines: this.#beingWritten(tones) };
			const lang = getLanguageFromPath(path);
			if (tool.toolName === "write") {
				const content = contentLines(tool.args?.content);
				// Only what shows is colored, as a file may be long.
				const shown = isOpen ? content : content.slice(0, FILE_LINES + 1);
				const lines = changeLines(
					content.map((text, at): DiffLine => ({ kind: "+", is: at + 1, text })),
					{ ...drawing, most: isOpen ? all : FILE_LINES, highlight: () => this.#colored(shown, lang) },
				);
				return { lines: lines.lines };
			}
			const change = changeLines(this.#changes(), {
				...drawing,
				highlight: (code) => highlight(code.join("\n"), lang).map(fromText),
			});
			return { lines: change.lines, isBeside: change.isBeside };
		}
		if (step.kind === "say" && tool.result) return { lines: this.#foreignBody(view) };
		// What it waits for, as a language server that still loads.
		if (isLive) return { lines: this.#output(view, outputOf(tool.result).trim(), false, true) };
		if (!isOpen) return { lines: [] };
		const output = outputOf(tool.result).replace(/\s+$/, "");
		if (tool.toolName === "read" && !tool.imageComponents.length) {
			const from = Number(tool.args?.offset) || 1;
			const content = output.split("\n");
			const colored = this.#colored(content, step.file && getLanguageFromPath(step.file.path));
			const digits = Math.max(3, String(from + content.length).length);
			return {
				lines: content.map((_, at) => [
					mark(`${String(from + at).padStart(digits)}  `, tones.faint),
					...(colored[at] ?? []),
				]),
			};
		}
		// What a search found is named from the folder it was in.
		const from = step.from === undefined ? view : { ...view, link: view.linkFrom(step.from) };
		return { lines: this.#output(from, output, false, false) };
	}

	/** Why a step that is no command failed, as much of it as tells. */
	#failure(view: View, text: string): Line[] {
		const { tones } = view.paint;
		const lines = text
			.split("\n")
			.flatMap((line) => wrapped(linked([run(plain(line), tones.muted)], view.link), measure(view.width) - 1));
		return this.#tool.expanded ? lines : lines.slice(0, FAILED_LINES);
	}

	/** What a step says, all of it or its last lines. */
	#output(view: View, text: string, isFailed: boolean, isTail: boolean): Line[] {
		const { tones } = view.paint;
		const { expanded: isOpen, isPartial: isLive } = this.#tool;
		const said = text === "" ? [] : text.split("\n");
		const most = isOpen ? said.length : isTail ? (isFailed ? FAILED_LINES : LIVE_LINES) : 0;
		return (most > 0 ? said.slice(-most) : []).flatMap((line, index) => {
			const isDark = isLive && !isOpen && said.length > most && index === 0;
			return writtenLine(view, line, { isFailed, isOpen, ...(isDark ? { ink: tones.faint } : {}) });
		});
	}

	/** The last lines of a file or an edit the model is still writing. */
	#beingWritten(tones: Tones): Line[] {
		const { args, executionStarted } = this.#tool;
		if (executionStarted) return [];
		const edits = Array.isArray(args?.edits) ? (args.edits as { newText?: unknown }[]) : [];
		const text = args?.content ?? edits.at(-1)?.newText ?? args?.newText;
		if (typeof text !== "string" || text === "") return [];
		const written = text.split("\n");
		const isFile = typeof args?.content === "string";
		const lines = written.slice(-LIVE_LINES).map((line, at): Line => {
			const number = Math.max(0, written.length - LIVE_LINES) + at + 1;
			const ink = written.length > LIVE_LINES && at === 0 ? tones.faint : tones.muted;
			return [mark(`+ ${isFile ? String(number).padStart(3) : "   "}  `, tones.faint), run(plain(line), ink)];
		});
		return comingOut(lines, tones.line, tones.muted);
	}

	#colored(code: string[], lang: string | undefined): Line[] {
		const text = code.map(plain).join("\n");
		if (this.#code?.of !== text) this.#code = { of: text, lines: highlight(text, lang).map(fromText) };
		return this.#code.lines;
	}

	/** What an extension draws of its tool's result, or else what it says once you open it. */
	#foreignBody(view: View): Line[] {
		const tool = this.#tool;
		if (!tool.toolDefinition?.renderResult) {
			if (tool.isPartial) return this.#output(view, outputOf(tool.result).trim(), false, true);
			return tool.expanded ? this.#output(view, outputOf(tool.result).trim(), false, false) : [];
		}
		const lines = (tool.resultRendererComponent?.render(Math.max(20, view.width - 8)) ?? []).map((line) =>
			trimmed(fromText(line.trimEnd()), 1),
		);
		const isEmpty = (line: Line | undefined) => line !== undefined && textOf(line).trim() === "";
		while (isEmpty(lines[0])) lines.shift();
		while (isEmpty(lines.at(-1))) lines.pop();
		return lines.map((line) => linked(line, view.link));
	}
}

/** A line a command wrote, broken where it is open or failed and else cut: a check in green, and in a failure, errors in red. */
function writtenLine(
	{ paint, link, width }: View,
	line: string,
	{ isFailed, isOpen, ink }: { isFailed: boolean; isOpen: boolean; ink?: Tones["line"] },
): Line[] {
	const { tones } = paint;
	const isError = isFailed && /\b(?:error|fail(?:ed|ure)?|fatal|panic|exception)\b|[✗✘✕×]/i.test(line);
	const color = ink ?? (isError ? tones.failed : tones.muted);
	const sign = /^(\s*)([✓✔√])/.exec(line);
	const shown: Line = sign
		? [run(`${plain(sign[1] ?? "")}${sign[2]}`, ink ?? tones.done), run(plain(line.slice(sign[0].length)), color)]
		: [run(plain(line), color)];
	const withLinks = linked(shown, link);
	if (isOpen) return folded(withLinks, width - 6);
	// Why something failed is there to be read; what goes on is only glanced at, a line at a time.
	return isFailed ? folded(withLinks, width - 6).slice(0, FAILED_FOLDS) : [cut(withLinks, width - 6)];
}

/** The lines of a file as it is written, without the empty one after its last line feed. */
function contentLines(content: unknown): string[] {
	return typeof content === "string" && content !== "" ? content.replace(/\n$/, "").split("\n") : [];
}

/** A line without the air before it, or without so many cells of it. */
function trimmed(line: Line, most = Number.POSITIVE_INFINITY): Line {
	let left = most;
	const kept: Line = [];
	for (const one of line) {
		if (left <= 0 || kept.length > 0) {
			kept.push(one);
			continue;
		}
		const air = Math.min(left, one.t.length - one.t.trimStart().length);
		left -= air;
		const rest = one.t.slice(air);
		if (rest) kept.push({ ...one, t: rest });
	}
	return kept;
}

/** Markdown pi puts on the page itself, as what /hotkeys and /changelog show. */
export class ProsePart extends Part {
	readonly #data: ReturnType<typeof dataOf.markdown>;
	readonly #text = new Text();

	constructor(component: Markdown) {
		super();
		this.#data = dataOf.markdown(component);
	}

	protected key(): string {
		return this.#data.text;
	}

	protected rows(view: View): Row[] {
		const lines = this.#text.lines(view, this.#data.text, view.width - 5, () => ({}));
		return rowsOf(lines.map((line) => under([raw(line)])));
	}
}

/** A command you ran yourself, behind your bar. */
export class ShellPart extends Part {
	readonly #data: ReturnType<typeof dataOf.shell>;
	readonly #id = partId();
	#began: number | undefined;

	constructor(component: BashExecutionComponent) {
		super();
		this.#data = dataOf.shell(component);
	}

	protected key(): string {
		const { outputLines, status, expanded } = this.#data;
		return [outputLines.length, outputLines.at(-1)?.length, status, expanded].join("|");
	}

	protected rows(view: View): Row[] {
		const { motion, paint, link } = view;
		const { tones } = paint;
		const { command, outputLines, status, exitCode, expanded, colorKey, fullOutputPath } = this.#data;
		const isLive = status === "running";
		if (isLive) {
			this.#began ??= motion.now;
			motion.flow();
		}
		const bar = isLive
			? ramp(tones.line, tones.works)(0.25 + 0.75 * motion.breath(1400))
			: goneDark(view, `shell:${this.#id}`, false, status === "error" ? tones.failed : tones.done, tones.accent);
		if (isLive) motion.settled(`shell:${this.#id}`, true, 900);
		const act = () => this.#data.setExpanded(!expanded);
		const room = view.width - GUTTER - 1;
		const [typed = "", ...rest] = command.split("\n");
		const says: Line[] = [];
		if (isLive && this.#began !== undefined) says.push([run(lasted(motion.now - this.#began), tones.faint)]);
		if (status === "error") says.push([run(`exit ${exitCode}`, tones.failed)]);
		if (status === "cancelled") says.push([run("stopped", tones.faint)]);
		if (colorKey === "dim") says.push([run("kept from the agent", tones.faint)]);
		const barred = [
			...followed(
				folded([mark("$ ", tones.faint), run(plain(typed), tones.text)], room, { isShell: true }),
				says,
				room,
			),
			...rest.flatMap((line) => folded([mark("  "), run(plain(line), tones.text)], room, { isShell: true })),
		];
		const said = outputLines
			.join("\n")
			.replace(/^(?:[ \t]*\n)+|\s+$/g, "")
			.split("\n");
		const shown = said.length === 1 && said[0] === "" ? [] : expanded ? said : said.slice(-SHELL_LINES);
		const hidden = said.length - shown.length;
		const lines = shown.flatMap((line) => writtenLine(view, line, { isFailed: status === "error", isOpen: expanded }));
		if (hidden > 0 && shown.length > 0)
			lines.unshift([mark(`${many(hidden, "line")} before  ${view.key("app.tools.expand")}`, tones.faint)]);
		if (fullOutputPath) lines.push(linked([run(`All of it is in ${fullOutputPath}`, tones.faint)], link));
		const falls = ramp(mixed(tones.line, tones.accent, 0.6), tones.line);
		return [
			...barred.map((line) => row(marked([run("▌", bar)], line), act)),
			...rowsOf(
				hanging(
					lines.map((line): Line => [mark(" "), ...line]),
					falls,
				),
				act,
			),
		];
	}
}

/** Something said of the session in one line, with more of it once you open it. */
export class NotedPart extends Part {
	readonly #note: () => Note;
	readonly #toggle: (() => void) | undefined;
	readonly #text = new Text();
	#isLine = true;

	constructor(note: () => Note, toggle?: () => void) {
		super();
		this.#note = note;
		this.#toggle = toggle;
	}

	protected key(): string {
		const { sign, ink, name, says, command, text, isOpen } = this.#note();
		return [sign, ink, name, says, command, text?.length, isOpen].join("|");
	}

	override get isQuiet(): boolean {
		return this.#isLine;
	}

	/** Whether the landing shows what it tells. */
	get isOnLanding(): boolean {
		return this.#note().isOnLanding === true;
	}

	protected rows(view: View): Row[] {
		const { tones } = view.paint;
		const { sign = "·", ink = "muted", name, says, command, text, isPlain, isOpen } = this.#note();
		const act = text ? this.#toggle : undefined;
		const head: Line = [run(plain(name), tones.muted)];
		if (command) head.push(mark("  $ ", tones.faint), run(plain(command.split("\n")[0] ?? ""), tones.soft));
		if (says) head.push(run(`  ${plain(says)}`, tones.faint));
		const lines = wrapped(head, view.width - 5);
		this.#isLine = lines.length === 1 && !(isOpen && text);
		const rows = lines.map((line, at) => row(at === 0 ? marked([run(sign, tones[ink])], line) : under(line), act));
		if (!isOpen || !text) return rows;
		const falls = ramp(tones.faint, tones.line);
		if (isPlain) {
			const lines = text
				.split("\n")
				.flatMap((line) => folded(linked([run(plain(line), tones.muted)], view.link), view.width - 6));
			return [...rows, ...rowsOf(hanging(lines, falls))];
		}
		const body = this.#text
			.lines(view, text, measure(view.width), () => ({
				isThought: true,
				transform: view.transform("custom", () => false, {}),
			}))
			.map((line): Line => [raw(line)]);
		return [...rows, ...rowsOf(hanging(body, falls))];
	}
}

/** What pi or Castro tells you beside the conversation: that something was done, a warning, or an error. */
export class ToldPart extends Part {
	text: string;
	readonly kind: "said" | "warning" | "error";
	readonly #id = partId();

	constructor(kind: ToldPart["kind"], text: string) {
		super();
		this.kind = kind;
		this.text = text;
	}

	protected key(): string {
		return this.text;
	}

	protected rows(view: View): Row[] {
		const { tones } = view.paint;
		const [sign, color, ink] =
			this.kind === "error"
				? ["●", tones.failed, tones.failed]
				: this.kind === "warning"
					? ["●", tones.asks, tones.soft]
					: ["·", tones.muted, tones.muted];
		const lit = view.motion.settled(`told:${this.#id}`, this.text, 500, true);
		const lines = this.text
			.split("\n")
			.flatMap((line) => wrapped(linked([run(plain(line), ramp(tones.line, ink)(lit))], view.link), view.width - 5));
		return lines.map((line, at) => row(at === 0 ? marked([run(sign, color)], line) : under(line)));
	}
}

/**
 * What is wrong with something pi loaded: `[Skill warnings]`, as pi heads it, then each file, two spaces in and in the
 * color of a warning or an error, with what pi says of it two more in.
 */
export function troubleRows(view: View, said: readonly string[]): Row[] {
	const { tones } = view.paint;
	const [head = "", ...rest] = said;
	const heading = stripTerminalSequences(head)
		.trim()
		.replace(/^\[|\]$/g, "");
	let isDetail = false;
	return [
		row(marked([run("●", tones.asks)], [run(heading, tones.soft)])),
		...rest.map((line) => {
			const text = stripTerminalSequences(line).trimEnd();
			// What pi broke a line at goes on without the air the line began with.
			if (text.startsWith("  ")) isDetail = text.startsWith("    ");
			const shown = isDetail ? [run(text.trimStart(), tones.muted)] : trimmed(fromText(line.trimEnd()));
			return row(under(linked(shown, view.link), isDetail ? 2 : 0));
		}),
	];
}

/** What a turn came to, kept in the session as it ends. */
export interface TurnEnd {
	ms: number;
	steps: number;
	files: number;
	added: number;
	removed: number;
	isStopped?: boolean;
	isFailed?: boolean;
}

/** The thin rule a turn ends in, which runs out into the dark. */
export class EndPart extends Part {
	readonly #end: TurnEnd;
	readonly #id = partId();
	readonly #isNew: boolean;

	constructor(end: TurnEnd, isNew: boolean) {
		super();
		this.#end = end;
		this.#isNew = isNew;
	}

	protected key(): string {
		return "";
	}

	protected rows(view: View): Row[] {
		const { tones } = view.paint;
		const { ms, steps, files, added, removed, isStopped, isFailed } = this.#end;
		const facts = [
			...(isStopped ? ["stopped"] : isFailed ? ["failed"] : []),
			lasted(ms),
			...(steps > 0 ? [many(steps, "step")] : []),
			...(files > 0 ? [many(files, "file")] : []),
		].join(" · ");
		const line: Line = [mark("─ ", tones.line), run(facts, tones.faint)];
		if (added) line.push(run(` +${added}`, tones.done));
		if (removed) line.push(run(` −${removed}`, tones.failed));
		line.push(mark(" "));
		const rest = Math.max(0, measure(view.width) + 2 - width(line));
		const share = this.#isNew ? view.motion.settled(`end:${this.#id}`, this.#id, 500, true) : 1;
		// It ends before it is as dark as the ground, which the terminal may show in more than one color.
		const drawn = Math.round(rest * 0.86 * share);
		const fall = ramp(tones.line, tones.ground);
		for (let at = 0; at < drawn; at += 4) line.push(mark("─".repeat(Math.min(4, drawn - at)), fall(at / rest)));
		return [row([mark(" "), ...line])];
	}
}

/** What you answered, which is yours as well, so it has your bar. */
export interface AnswerLine {
	name: string;
	says: string;
	notes: string[];
}

export function answerRows(view: View, answers: readonly AnswerLine[], bar: Tones["line"]): Row[] {
	const { tones } = view.paint;
	const wide = Math.max(...answers.map((answer) => width([run(answer.name)]))) + 2;
	const room = Math.max(10, view.width - 5 - wide);
	return answers.flatMap(({ name, says, notes }) => {
		const lines = [
			...wrapped([run(says, tones.text)], room).map(
				(line, at): Line => [run(at === 0 ? name.padEnd(wide) : " ".repeat(wide), tones.muted), ...line],
			),
			...notes.flatMap((note) =>
				wrapped([run(`“${note}”`, tones.soft)], room).map((line): Line => [run(" ".repeat(wide)), ...line]),
			),
		];
		return lines.map((line) => row(marked([run("▌", bar)], line)));
	});
}

/** The skill a message runs. */
export function skillPart(component: SkillInvocationMessageComponent): NotedPart {
	const data = dataOf.skill(component);
	return new NotedPart(
		() => ({ name: `Skill ${data.skillBlock.name}`, text: data.skillBlock.content, isOpen: data.expanded }),
		() => data.setExpanded(!data.expanded),
	);
}

/** What is left of messages that were compacted, or of a branch that was left. */
export function summaryPart(component: CompactionSummaryMessageComponent | BranchSummaryMessageComponent): NotedPart {
	const data = dataOf.summary(component);
	const { tokensBefore, summary } = data.message;
	const name = tokensBefore === undefined ? "Summary of the branch left" : "Compacted";
	const says = tokensBefore === undefined ? undefined : `from ${tokensBefore.toLocaleString("en-US")} tokens`;
	return new NotedPart(
		() => ({ name, says, text: summary, isOpen: data.expanded }),
		() => data.setExpanded(!data.expanded),
	);
}
