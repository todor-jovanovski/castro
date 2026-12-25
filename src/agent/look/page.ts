// The page: pi's conversation, drawn as Castro's. It goes through the components pi put there, has a part draw each
// that it knows, sets air between them, and draws any other as it draws itself, at the words' own edge. What the agent
// says has air around it, and so has a thought with the steps it led to, which stand close to each other.
import {
	AssistantMessageComponent,
	BashExecutionComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
	CustomMessageComponent,
	DynamicBorder,
	SkillInvocationMessageComponent,
	ToolExecutionComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Markdown,
	MouseRegion,
	Spacer,
	type TuiMouseEvent,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { mark, type Row, raw, row } from "../../tui/ink.ts";
import { AskPart } from "./ask-part.ts";
import { Noted } from "./noted.ts";
import type { Part, View } from "./part.ts";
import {
	AssistantPart,
	EndPart,
	NotedPart,
	ProsePart,
	ShellPart,
	StepPart,
	skillPart,
	summaryPart,
	ToldPart,
	type TurnEnd,
	YouPart,
} from "./parts.ts";
import { dataOf, type MouseAnswer, type ScreenPart } from "./pi-screen.ts";
import type { ThoughtClock } from "./thoughts.ts";

/** The session entry that keeps what a turn came to. */
export const TURN_ENTRY = "castro-turn";
/** What a component Castro does not draw is moved in by, so its words begin where the others' do. */
const INDENT = 2;

/** What pi tells of a new session, which shows by itself. */
const SHOWS_ITSELF = /✓ New session started/;

/** What the page is drawn between. */
export interface Surroundings {
	/** Whether the landing is above it. */
	isLanding: boolean;
	tail: (from: number) => Row[];
	toLines: (rows: readonly Row[]) => string[];
}

/** Something told on the page, as one of the components of pi's conversation. */
export class Told implements Component {
	readonly part: ToldPart;

	constructor(kind: ToldPart["kind"], text: string) {
		this.part = new ToldPart(kind, text);
	}

	invalidate(): void {}

	/** Its lines where the look cannot draw the page. */
	render(width: number): string[] {
		return wrapTextWithAnsi(this.part.text, Math.max(1, width));
	}
}

/** Which stand close together: those of one kind, as long as nothing hangs below them. */
const kinOf = (part: Part): string | undefined =>
	!part.isQuiet ? undefined : part instanceof StepPart ? "step" : part instanceof NotedPart ? "noted" : undefined;

interface Placed {
	child: Component;
	part: Part | undefined;
	rows: readonly Row[] | undefined;
	lines: readonly string[];
	/** Whether an empty line goes before it, and where its own first line is. */
	air: boolean;
	at: number;
}

interface Foreign {
	source: readonly string[];
	lines: string[];
	/** How many empty lines it began with, which its mouse events still count. */
	skipped: number;
	air: boolean;
}

export class Page {
	readonly #chat: ScreenPart;
	readonly #clock: ThoughtClock;
	readonly #parts = new WeakMap<Component, Part>();
	readonly #foreign = new WeakMap<Component, Foreign>();
	#placed: Placed[] = [];
	#lines: string[] = [];
	/** Whether something was left of the landing under it. */
	#hasTail = false;
	#width = 0;

	constructor(chat: ScreenPart, clock: ThoughtClock) {
		this.#chat = chat;
		this.#clock = clock;
	}

	/** The part that draws a component of pi's, or nothing for one Castro does not know. */
	partOf(child: Component): Part | undefined {
		const known = this.#parts.get(child);
		if (known) return known;
		const part = this.#newPart(child);
		if (part) this.#parts.set(child, part);
		return part;
	}

	#newPart(child: Component): Part | undefined {
		if (child instanceof Told) return child.part;
		if (child instanceof Markdown) return new ProsePart(child);
		if (child instanceof UserMessageComponent) return new YouPart(child);
		if (child instanceof AssistantMessageComponent) return new AssistantPart(child, this.#clock);
		if (child instanceof ToolExecutionComponent)
			return dataOf.tool(child).toolName === "ask" ? new AskPart(child) : new StepPart(child);
		if (child instanceof BashExecutionComponent) return new ShellPart(child);
		if (child instanceof SkillInvocationMessageComponent) return skillPart(child);
		if (child instanceof CompactionSummaryMessageComponent || child instanceof BranchSummaryMessageComponent)
			return summaryPart(child);
		const entry = dataOf.entry(child);
		if (entry?.entry.customType === TURN_ENTRY) {
			const { timestamp } = entry.entry as { timestamp?: string };
			const isNew = timestamp !== undefined && Date.now() - Date.parse(timestamp) < 2000;
			return new EndPart(entry.entry.data as TurnEnd, isNew);
		}
		const custom = child instanceof CustomMessageComponent ? dataOf.custom(child) : entry;
		if (custom?.customComponent instanceof Noted) {
			const noteOf = () => (custom.customComponent as Noted).note;
			const { setExpanded } = child as { setExpanded?: (expanded: boolean) => void };
			return new NotedPart(noteOf, setExpanded && (() => setExpanded.call(child, !noteOf().isOpen)));
		}
		return undefined;
	}

	/** Whether something has been said in the session. */
	get isBegun(): boolean {
		return this.#chat.children.some(
			(child) =>
				child instanceof UserMessageComponent ||
				child instanceof AssistantMessageComponent ||
				child instanceof ToolExecutionComponent ||
				child instanceof SkillInvocationMessageComponent ||
				child instanceof BashExecutionComponent ||
				child instanceof CompactionSummaryMessageComponent ||
				child instanceof CustomMessageComponent,
		);
	}

	/** What goes on right now: the last thing that is not over. */
	get live(): Part | undefined {
		const { children } = this.#chat;
		for (let at = children.length - 1; at >= 0; at--) {
			const child = children[at] as Component;
			if (child instanceof UserMessageComponent) return undefined;
			if (child instanceof ToolExecutionComponent && dataOf.tool(child).isPartial) return this.partOf(child);
			if (child instanceof AssistantMessageComponent) {
				const { isStreaming } = dataOf.assistant(child);
				return isStreaming ? this.partOf(child) : undefined;
			}
		}
		return undefined;
	}

	/** Lines of a component Castro does not draw, without the air around it and moved in to where words begin. */
	#drawnByItself(child: Component, width: number): Foreign {
		const source = child.render(Math.max(1, width - INDENT));
		const known = this.#foreign.get(child);
		if (known?.source === source) return known;
		const isAir = (line: string | undefined) => line !== undefined && (line.trim() === "" || SHOWS_ITSELF.test(line));
		let [from, to] = [0, source.length];
		while (from < to && isAir(source[from])) from++;
		while (to > from && isAir(source[to - 1])) to--;
		const foreign: Foreign = {
			source,
			lines: source.slice(from, to).map((line) => `${" ".repeat(INDENT)}${line}`),
			skipped: from,
			air: from > 0,
		};
		this.#foreign.set(child, foreign);
		return foreign;
	}

	/** Draws the page: below the landing, or with what is left of that under it, as `tail` gives it from a line on. */
	render(view: View, { isLanding, tail, toLines }: Surroundings): string[] {
		const { width } = view;
		const placed: Placed[] = [];
		let at = 0;
		let kin: string | undefined;
		let isUnderHeadline = false;
		let isAfterKnown = true;
		let hasAir = true;
		const { children } = this.#chat;
		for (const [index, child] of children.entries()) {
			// pi's rules around what a command of its own shows say no more than the air there does.
			if (child instanceof Spacer || child instanceof DynamicBorder) {
				hasAir = true;
				continue;
			}
			const part = this.partOf(child);
			if (isLanding && part instanceof NotedPart && part.isOnLanding) continue;
			if (part instanceof AssistantPart) {
				const next = children.slice(index + 1, index + 4).map((each) => dataOf.entry(each)?.entry.customType);
				part.isStopTold = next.includes(TURN_ENTRY);
			}
			const drawn = part?.draw(view);
			const foreign = part ? undefined : this.#drawnByItself(child, width);
			const lines = drawn?.lines ?? foreign?.lines ?? [];
			if (lines.length === 0) continue;
			const own = part && kinOf(part);
			const isClose = (own !== undefined && own === kin) || (isUnderHeadline && part instanceof StepPart);
			const air = part ? !isClose : hasAir || isAfterKnown || foreign?.air === true;
			at += air ? 1 : 0;
			placed.push({ child, part, rows: drawn?.rows, lines, air, at });
			at += lines.length;
			kin = own;
			isUnderHeadline = part?.isHeadline === true;
			isAfterKnown = part !== undefined;
			hasAir = false;
		}
		const rest = tail(at + 1);
		// What stands before the first part that changed stays as it is, as in a long session nearly all of it does.
		const before = this.#placed;
		let same = 0;
		if (width === this.#width) {
			const isAsBefore = (each: Placed | undefined, was: Placed | undefined) =>
				each !== undefined && each.lines === was?.lines && each.air === was.air;
			while (isAsBefore(placed[same], before[same])) same++;
		}
		const isSame = same === placed.length && same === before.length && rest.length === 0 && this.#hasTail === false;
		this.#placed = placed;
		this.#width = width;
		if (isSame) return this.#lines;
		this.#hasTail = rest.length > 0;
		const last = placed[same - 1];
		const lines = last ? this.#lines.slice(0, last.at + last.lines.length) : [];
		for (const each of placed.slice(same)) {
			if (each.air) lines.push("");
			for (const line of each.lines) lines.push(line);
		}
		if (rest.length > 0) lines.push("", ...toLines(rest));
		this.#lines = lines;
		return lines;
	}

	#placedAt(y: number): Placed | undefined {
		let [low, high] = [0, this.#placed.length - 1];
		while (low <= high) {
			const middle = (low + high) >> 1;
			const each = this.#placed[middle] as Placed;
			if (y < each.at) high = middle - 1;
			else if (y >= each.at + each.lines.length) low = middle + 1;
			else return each;
		}
		return undefined;
	}

	/** The row at a line of the page. */
	rowAt(y: number): Row | undefined {
		const placed = this.#placedAt(y);
		if (!placed) return undefined;
		const own = placed.rows?.[y - placed.at];
		if (own) return own;
		const line = placed.lines[y - placed.at];
		return line === undefined ? undefined : row([mark(" ".repeat(INDENT)), raw(line.slice(INDENT))]);
	}

	handleMouse(event: TuiMouseEvent): MouseAnswer {
		const placed = this.#placedAt(event.y);
		if (!placed) return undefined;
		if (placed.rows) {
			if (event.type !== "click" || event.button !== "left") return undefined;
			const act = placed.rows[event.y - placed.at]?.act;
			if (!act) return undefined;
			act(event.x);
			return { handled: true };
		}
		if (event.x < INDENT) return undefined;
		const { skipped = 0, source = [] } = this.#foreign.get(placed.child) ?? {};
		return new MouseRegion(placed.child, () => undefined).handleMouse({
			...event,
			x: event.x - INDENT,
			y: event.y - placed.at + skipped,
			width: event.width - INDENT,
			height: source.length,
		});
	}
}
