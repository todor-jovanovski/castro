// Markdown as Castro's terminal UI shows it: prose no wider than the eye follows, lists behind small dots, tables without
// a box, and code without its fences, in the colors of the look. pi-tui's Markdown parses it, keeps the blocks that did
// not change while a message streams, and draws what is inside a line; only how blocks are drawn is Castro's.
import {
	Markdown,
	type MarkdownOptions,
	type MarkdownTheme,
	type Token,
	type Tokens,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { folded, fromText, toText } from "./ink.ts";
import type { Paint } from "./tones.ts";

/** The widest a line of prose gets, so the eye finds the next one. */
export const MEASURE = 96;
/** What is between two columns of a table. */
const COLUMN_GAP = 3;
const LONGEST_WORD = 30;

/** How the text around a run of inline Markdown looks, which it goes back to after each. */
interface InlineStyle {
	applyText: (text: string) => string;
	stylePrefix: string;
}

/** The parts of pi-tui's Markdown that draw its blocks, which its types keep to itself. */
interface BlockRenderer {
	render(width: number): string[];
	invalidate(): void;
	setText(text: string): void;
	renderToken(token: Token, width: number, next: string | undefined, style?: InlineStyle): string[];
	renderInlineTokens(tokens: Token[], style?: InlineStyle): string;
	/** The code of the block being drawn that is highlighted already. */
	blockHighlightedCode?: Map<string, string[]>;
}

const Blocks = Markdown as unknown as new (
	text: string,
	paddingX: number,
	paddingY: number,
	theme: MarkdownTheme,
	defaultTextStyle?: ConstructorParameters<typeof Markdown>[4],
	options?: MarkdownOptions,
) => BlockRenderer;

export interface ProseOptions {
	paint: Paint;
	/** Whether it leans and is quiet, as thoughts do. */
	isThought?: boolean;
	/** Colors code, each line of it, by its language. */
	highlight: (code: string, lang: string | undefined) => string[];
	/** Changes the Markdown before it is drawn, as links do. */
	transform?: MarkdownOptions["transform"];
	resolveLink?: MarkdownTheme["resolveLink"];
	showLinkUrls?: boolean;
	/** Keeps a list's own numbers and a backslash as they were typed. */
	isTyped?: boolean;
}

function themeOf({ paint, isThought, highlight, resolveLink, showLinkUrls }: ProseOptions): MarkdownTheme {
	const { tones } = paint;
	const ink = isThought ? tones.muted : tones.text;
	const styled = (code: number, end: number) => (text: string) => `\x1b[${code}m${text}\x1b[${end}m`;
	return {
		heading: (text) => paint.fg(isThought ? tones.soft : ink, text),
		link: (text) => paint.fg(tones.link, text),
		linkUrl: (text) => paint.fg(tones.muted, text),
		code: (text) => paint.fg(isThought ? tones.soft : tones.link, text),
		codeBlock: (text) => text,
		codeBlockBorder: (text) => paint.fg(tones.line, text),
		quote: (text) => paint.fg(isThought ? tones.muted : tones.soft, text),
		quoteBorder: (text) => paint.fg(tones.line, text),
		hr: (text) => paint.fg(tones.line, text),
		listBullet: (text) => paint.fg(tones.muted, text),
		bold: styled(1, 22),
		italic: styled(3, 23),
		underline: styled(4, 24),
		strikethrough: styled(9, 29),
		highlightCode: highlight,
		resolveLink,
		showLinkUrls,
	};
}

export class Prose extends Blocks {
	readonly #paint: Paint;
	readonly #theme: MarkdownTheme;
	readonly #isTyped: boolean;

	constructor(text: string, options: ProseOptions) {
		const { paint, isThought, transform, isTyped = false } = options;
		const theme = themeOf(options);
		super(
			text,
			0,
			0,
			theme,
			isThought ? { color: (each) => paint.fg(paint.tones.muted, each), italic: true } : undefined,
			{ transform, preserveOrderedListMarkers: isTyped, preserveBackslashEscapes: isTyped },
		);
		this.#paint = paint;
		this.#theme = theme;
		this.#isTyped = isTyped;
	}

	/** Its lines at a width, without the air pi-tui fills them up with. */
	lines(width: number): string[] {
		return this.render(Math.max(1, width)).map((line) => line.replace(/ +$/, ""));
	}

	override renderToken(token: Token, width: number, next: string | undefined, style?: InlineStyle): string[] {
		const measure = Math.min(width, MEASURE);
		const air = next && next !== "space" ? [""] : [];
		switch (token.type) {
			case "heading": {
				const { heading, bold } = this.#theme;
				const apply = (text: string) => heading(bold(text));
				const [prefix = ""] = apply("\0").split("\0");
				const text = this.renderInlineTokens(token.tokens ?? [], { applyText: apply, stylePrefix: prefix });
				return [...wrapTextWithAnsi(text, measure), ...air];
			}
			case "paragraph":
				return [...wrapTextWithAnsi(this.renderInlineTokens(token.tokens ?? [], style), measure), ...air];
			case "text":
				return wrapTextWithAnsi(this.renderInlineTokens([token], style), measure);
			case "code":
				return [...this.#code(token as Tokens.Code, width), ...air];
			case "list":
				return [...this.#list(token as Tokens.List, width, style), ...air];
			case "table":
				return [...this.#table(token as Tokens.Table, width, style), ...air];
			case "blockquote":
				return [...this.#quote(token as Tokens.Blockquote, width), ...air];
			case "hr":
				return [this.#theme.hr("─".repeat(measure)), ...air];
			default:
				return super.renderToken(token, width, next, style);
		}
	}

	#code({ text, lang }: Tokens.Code, width: number): string[] {
		const known = this.blockHighlightedCode;
		const key = `${lang ?? ""}\0${text}`;
		const lines = known?.get(key) ?? this.#theme.highlightCode?.(text, lang) ?? text.split("\n");
		known?.set(key, lines);
		const room = Math.max(1, width - 2);
		return lines.flatMap((line) =>
			visibleWidth(line) <= room
				? [`  ${line}`]
				: folded(fromText(line), room).map((part) => `  ${toText(part, this.#paint.mode)}`),
		);
	}

	#list(list: Tokens.List, width: number, style: InlineStyle | undefined): string[] {
		const { tones } = this.#paint;
		const start = typeof list.start === "number" ? list.start : 1;
		const lines: string[] = [];
		list.items.forEach((item, index) => {
			const typed = this.#isTyped ? /^ {0,3}(\d{1,9}[.)])/.exec(item.raw)?.[1] : undefined;
			const sign = list.ordered ? `${typed ?? `${start + index}.`} ` : item.task ? "" : "· ";
			const box = item.task ? this.#paint.fg(item.checked ? tones.done : tones.faint, item.checked ? "▪ " : "▫ ") : "";
			const marker = `${sign ? this.#theme.listBullet(sign) : ""}${box}`;
			const wide = visibleWidth(marker);
			const room = Math.max(1, Math.min(width, MEASURE) - wide);
			const inside: string[] = [];
			item.tokens.forEach((token, at) => {
				const isWide = token.type === "code" || token.type === "table";
				const drawn = this.renderToken(token, isWide ? Math.max(1, width - wide) : room, undefined, style);
				// What stands apart in the text stands apart here too.
				if (at > 0 && list.loose && item.tokens[at - 1]?.type !== "space" && token.type !== "space") inside.push("");
				inside.push(...drawn);
			});
			if (inside.length === 0) inside.push("");
			inside.forEach((line, at) => {
				lines.push(at === 0 ? `${marker}${style?.stylePrefix ?? ""}${line}` : `${" ".repeat(wide)}${line}`);
			});
			if (list.loose && index < list.items.length - 1) lines.push("");
		});
		return lines;
	}

	#quote({ tokens = [] }: Tokens.Blockquote, width: number): string[] {
		const { quote, quoteBorder, italic } = this.#theme;
		const apply = (text: string) => quote(italic(text));
		const [prefix = ""] = apply("\0").split("\0");
		const room = Math.max(1, Math.min(width, MEASURE) - 2);
		const lines = tokens.flatMap((token, at) =>
			this.renderToken(token, room, tokens[at + 1]?.type, { applyText: apply, stylePrefix: prefix }),
		);
		while (lines.at(-1) === "") lines.pop();
		return lines.map((line) => `${quoteBorder("│ ")}${line}`);
	}

	#table(table: Tokens.Table, width: number, style: InlineStyle | undefined): string[] {
		const { tones } = this.#paint;
		const muted = (text: string) => this.#paint.fg(tones.muted, text);
		const [mutedPrefix = ""] = muted("\0").split("\0");
		const head = table.header.map((cell) =>
			this.renderInlineTokens(cell.tokens, { applyText: muted, stylePrefix: mutedPrefix }),
		);
		const rows = table.rows.map((cells) => cells.map((cell) => this.renderInlineTokens(cell.tokens, style)));
		const all = [head, ...rows];
		const count = head.length;
		const natural = head.map((_, column) => Math.max(1, ...all.map((cells) => visibleWidth(cells[column] ?? ""))));
		const room = width - COLUMN_GAP * (count - 1);
		if (room < count * 3) {
			// Too narrow for columns: each row as what its cells are called and what they hold.
			return rows.flatMap((cells, at) => [
				...(at > 0 ? [""] : []),
				...cells.flatMap((cell, column) => wrapTextWithAnsi(`${head[column] ?? ""} ${cell}`, Math.max(1, width))),
			]);
		}
		const least = head.map((_, column) =>
			Math.min(
				LONGEST_WORD,
				Math.max(1, ...all.flatMap((cells) => (cells[column] ?? "").split(/\s+/).map(visibleWidth))),
			),
		);
		const wide = columnWidths(natural, least, room);
		const drawn = (cells: string[]): string[] => {
			const parts = wide.map((each, column) => wrapTextWithAnsi(cells[column] ?? "", each));
			return Array.from({ length: Math.max(...parts.map((part) => part.length)) }, (_, line) =>
				parts
					.map((part, column) => {
						const text = part[line] ?? "";
						return column === count - 1
							? text
							: text + " ".repeat(Math.max(0, (wide[column] ?? 0) - visibleWidth(text)));
					})
					.join(" ".repeat(COLUMN_GAP)),
			);
		};
		const body = rows.map(drawn);
		// Rows of one line stand close; where one takes more, air tells them apart.
		const isLoose = body.some((lines) => lines.length > 1);
		return [
			...drawn(head),
			wide.map((each) => this.#paint.fg(tones.line, "─".repeat(each))).join(" ".repeat(COLUMN_GAP)),
			...body.flatMap((lines, at) => (isLoose && at > 0 ? ["", ...lines] : lines)),
		];
	}
}

/** How wide each column is: as wide as it wants to be, or else at least its longest word and a share of what is left. */
export function columnWidths(natural: readonly number[], least: readonly number[], room: number): number[] {
	const sum = (widths: readonly number[]) => widths.reduce((all, each) => all + each, 0);
	if (sum(natural) <= room) return [...natural];
	const base = least.map((each, column) => Math.min(each, natural[column] ?? each));
	// Where not even the longest words fit, the widest columns give way first.
	while (sum(base) > room) {
		const widest = base.indexOf(Math.max(...base));
		if ((base[widest] ?? 0) <= 1) break;
		base[widest] = (base[widest] as number) - 1;
	}
	const wants = natural.map((each, column) => each - (base[column] ?? 0));
	const left = room - sum(base);
	const wanted = sum(wants);
	const widths = base.map((each, column) => each + Math.floor(((wants[column] ?? 0) / Math.max(1, wanted)) * left));
	for (let column = 0, spare = room - sum(widths); spare > 0 && column < widths.length; column++) {
		if ((widths[column] ?? 0) >= (natural[column] ?? 0)) continue;
		widths[column] = (widths[column] as number) + 1;
		spare--;
	}
	return widths;
}
