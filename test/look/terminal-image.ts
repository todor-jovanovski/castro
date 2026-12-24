// Draws a terminal's screen as a picture, so Castro's terminal UI can be looked at while it is designed: the cells of a
// headless xterm.js, painted on a canvas in Chrome, with box drawing, blocks and Braille drawn as shapes, as Ghostty
// and Casterm draw them, since a font's own leave gaps between the lines.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type xterm from "@xterm/headless";
import { type Browser, chromium, type Page } from "playwright-core";
import { repoDir } from "../../build/paths.ts";
import { installedChrome } from "../../src/browser/chrome.ts";

/** A terminal's colors, as it reports them, and what a pane of it looks like behind the cells. */
export interface TerminalTheme {
	name: string;
	foreground: string;
	/** The background the terminal reports, which its panes may only average, as Casterm's gradient does. */
	background: string;
	/** The colors from the top of a pane to its bottom. */
	pane: [string, string];
	ansi: string[];
}

/** Casterm's Dusk, its default. */
export const DUSK: TerminalTheme = {
	name: "dusk",
	foreground: "#e8e0da",
	background: "#3e3642",
	pane: ["#4c3d41", "#312f42"],
	ansi: [
		...["#343344", "#ff9398", "#90e7b6", "#fcd08b", "#9bbbf5", "#e9a7e3", "#a4dff2", "#e8e0da"],
		...["#bcaab2", "#ffaaae", "#a8ecc6", "#fcdaa4", "#b1c9f7", "#edbae9", "#b8e6f4", "#ffffff"],
	],
};

/** Casterm's Day, its light look. */
export const DAY: TerminalTheme = {
	name: "day",
	foreground: "#373547",
	background: "#fffefa",
	pane: ["#fffefa", "#fbf8fb"],
	ansi: [
		...["#373547", "#c82d40", "#007041", "#a46311", "#3a5ec0", "#a53d9f", "#006d90", "#b2511e"],
		...["#807e8f", "#a42535", "#005c35", "#86510e", "#304d9d", "#873282", "#005976", "#807e8f"],
	],
};

/** Rosé Pine, as WezTerm shows it. */
export const ROSE_PINE: TerminalTheme = {
	name: "rose-pine",
	foreground: "#e0def4",
	background: "#191724",
	pane: ["#191724", "#191724"],
	ansi: [
		...["#26233a", "#eb6f92", "#31748f", "#f6c177", "#9ccfd8", "#c4a7e7", "#ebbcba", "#e0def4"],
		...["#6e6a86", "#eb6f92", "#31748f", "#f6c177", "#9ccfd8", "#c4a7e7", "#ebbcba", "#e0def4"],
	],
};

export const THEMES: TerminalTheme[] = [DUSK, DAY, ROSE_PINE];

/** One cell as the painter takes it: its text, its column's width, its colors and its attributes. */
type PaintedCell = [
	text: string,
	width: number,
	foreground: string,
	background: string,
	flags: number,
	column: number,
	row: number,
];

const BOLD = 1;
const ITALIC = 2;
const UNDERLINE = 4;
const STRIKE = 8;

function hex(value: number): string {
	return `#${value.toString(16).padStart(6, "0")}`;
}

/** An index of the 256 colors: the theme's 16, then the cube and the grays. */
function indexed(theme: TerminalTheme, index: number): string {
	if (index < 16) return theme.ansi[index] ?? theme.foreground;
	if (index >= 232) return hex((8 + (index - 232) * 10) * 0x010101);
	const level = (part: number) => (part === 0 ? 0 : 55 + part * 40);
	const value = index - 16;
	return hex((level(Math.floor(value / 36)) << 16) | (level(Math.floor(value / 6) % 6) << 8) | level(value % 6));
}

function blend(over: string, under: string, share: number): string {
	const channel = (color: string, at: number) => Number.parseInt(color.slice(at, at + 2), 16);
	return `#${[1, 3, 5]
		.map((at) => Math.round(channel(over, at) * share + channel(under, at) * (1 - share)))
		.map((value) => value.toString(16).padStart(2, "0"))
		.join("")}`;
}

function paintedCells(terminal: xterm.Terminal, theme: TerminalTheme): PaintedCell[] {
	const buffer = terminal.buffer.active;
	const cells: PaintedCell[] = [];
	for (let row = 0; row < terminal.rows; row++) {
		const line = buffer.getLine(buffer.viewportY + row);
		if (!line) continue;
		for (let column = 0; column < terminal.cols; column++) {
			const cell = line.getCell(column);
			if (!cell || cell.getWidth() === 0) continue;
			const colorOf = (rgb: boolean, palette: boolean, value: number) =>
				rgb ? hex(value) : palette ? indexed(theme, value) : "";
			let foreground = colorOf(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor()) || theme.foreground;
			let background = colorOf(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor());
			if (cell.isInverse()) {
				[foreground, background] = [background || theme.background, foreground];
			}
			if (cell.isDim()) foreground = blend(foreground, background || theme.background, 0.5);
			const text = cell.getChars();
			if ((text === "" || text === " ") && !background && !cell.isUnderline()) continue;
			const flags =
				(cell.isBold() ? BOLD : 0) |
				(cell.isItalic() ? ITALIC : 0) |
				(cell.isUnderline() ? UNDERLINE : 0) |
				(cell.isStrikethrough() ? STRIKE : 0);
			cells.push([text, cell.getWidth(), foreground, background, flags, column, row]);
		}
	}
	return cells;
}

/** Commit Mono, which Casterm shows terminals in, from its checkout beside this one; without it, Menlo. */
const FONT_FOLDER = join(repoDir, "..", "casterm", "assets", "fonts");
const CELL = { width: 9, height: 20, font: 15 };

/** The page's painter, which runs in Chrome: it knows nothing of this module but what it is given. */
function paint(input: {
	cells: PaintedCell[];
	cols: number;
	rows: number;
	pane: [string, string];
	cell: { width: number; height: number; font: number };
}): void {
	const { cells, cols, rows, pane, cell } = input;
	const scale = 2;
	const margin = 14;
	const canvas = document.querySelector("canvas") as HTMLCanvasElement;
	canvas.width = (cols * cell.width + margin * 2) * scale;
	canvas.height = (rows * cell.height + margin * 2) * scale;
	canvas.style.width = `${canvas.width / scale}px`;
	const context = canvas.getContext("2d") as CanvasRenderingContext2D;
	context.scale(scale, scale);
	const falling = context.createLinearGradient(0, 0, 0, canvas.height / scale);
	falling.addColorStop(0, pane[0]);
	falling.addColorStop(1, pane[1]);
	context.fillStyle = falling;
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.translate(margin, margin);

	const { width: w, height: h } = cell;
	// Which arms a box drawing character has, as left, right, up, down, each 0 for none, 1 light and 2 heavy.
	const arms: Record<string, [number, number, number, number]> = {
		"─": [1, 1, 0, 0],
		"━": [2, 2, 0, 0],
		"│": [0, 0, 1, 1],
		"┃": [0, 0, 2, 2],
		"┌": [0, 1, 0, 1],
		"┐": [1, 0, 0, 1],
		"└": [0, 1, 1, 0],
		"┘": [1, 0, 1, 0],
		"├": [0, 1, 1, 1],
		"┤": [1, 0, 1, 1],
		"┬": [1, 1, 0, 1],
		"┴": [1, 1, 1, 0],
		"┼": [1, 1, 1, 1],
		"╴": [1, 0, 0, 0],
		"╶": [0, 1, 0, 0],
		"╵": [0, 0, 1, 0],
		"╷": [0, 0, 0, 1],
		"╸": [2, 0, 0, 0],
		"╺": [0, 2, 0, 0],
		"╹": [0, 0, 2, 0],
		"╻": [0, 0, 0, 2],
	};
	const corners: Record<string, [number, number]> = { "╭": [1, 1], "╮": [-1, 1], "╰": [1, -1], "╯": [-1, -1] };
	const eighthsBelow = "▁▂▃▄▅▆▇█";
	const eighthsLeft = "▏▎▍▌▋▊▉";
	// Which quarters a block has: upper left, upper right, lower left, lower right.
	const quarters: Record<string, string> = {
		"▀": "1100",
		"▐": "0101",
		"▖": "0010",
		"▗": "0001",
		"▘": "1000",
		"▝": "0100",
		"▙": "1011",
		"▛": "1110",
		"▜": "1101",
		"▟": "0111",
		"▚": "1001",
		"▞": "0110",
	};

	const shape = (text: string, x: number, y: number): boolean => {
		const middleX = x + w / 2;
		const middleY = y + h / 2;
		const arm = arms[text];
		if (arm) {
			const [left, right, up, down] = arm;
			const across = (thick: number, from: number, to: number) =>
				thick && context.fillRect(from, middleY - thick * 0.6, to - from, thick * 1.2);
			const along = (thick: number, from: number, to: number) =>
				thick && context.fillRect(middleX - thick * 0.6, from, thick * 1.2, to - from);
			across(left, x, middleX + 0.6);
			across(right, middleX - 0.6, x + w);
			along(up, y, middleY + 0.6);
			along(down, middleY - 0.6, y + h);
			return true;
		}
		const corner = corners[text];
		if (corner) {
			const [toX, toY] = corner;
			const radius = w / 2;
			context.lineWidth = 1.2;
			context.beginPath();
			context.moveTo(middleX, toY > 0 ? y + h : y);
			context.lineTo(middleX, middleY + toY * radius);
			context.quadraticCurveTo(middleX, middleY, middleX + toX * radius, middleY);
			context.stroke();
			return true;
		}
		const below = eighthsBelow.indexOf(text);
		if (below !== -1) {
			const height = ((below + 1) / 8) * h;
			context.fillRect(x, y + h - height, w, height);
			return true;
		}
		const left = eighthsLeft.indexOf(text);
		if (left !== -1) {
			context.fillRect(x, y, ((left + 1) / 8) * w, h);
			return true;
		}
		const shade = "░▒▓".indexOf(text);
		if (shade !== -1) {
			context.globalAlpha = (shade + 1) / 4;
			context.fillRect(x, y, w, h);
			context.globalAlpha = 1;
			return true;
		}
		const quarter = quarters[text];
		if (quarter) {
			[...quarter].forEach((on, at) => {
				if (on === "1") context.fillRect(x + ((at % 2) * w) / 2, y + (Math.floor(at / 2) * h) / 2, w / 2, h / 2);
			});
			return true;
		}
		if (text === "▕") {
			context.fillRect(x + (w * 7) / 8, y, w / 8, h);
			return true;
		}
		if (text === "▔") {
			context.fillRect(x, y, w, h / 8);
			return true;
		}
		const dashes = text === "╌" ? 2 : text === "┄" ? 3 : text === "┈" ? 4 : 0;
		if (dashes) {
			for (let at = 0; at < dashes; at++) {
				context.fillRect(x + ((at + 0.2) * w) / dashes, middleY - 0.6, (0.6 * w) / dashes, 1.2);
			}
			return true;
		}
		if (text === "╎" || text === "┆" || text === "┊") {
			for (let at = 0; at < 3; at++) context.fillRect(middleX - 0.6, y + ((at + 0.2) * h) / 3, 1.2, (0.6 * h) / 3);
			return true;
		}
		const code = text.codePointAt(0) ?? 0;
		if (code > 0x2800 && code <= 0x28ff) {
			const dots = code - 0x2800;
			const places = [
				[0, 0],
				[0, 1],
				[0, 2],
				[1, 0],
				[1, 1],
				[1, 2],
				[0, 3],
				[1, 3],
			];
			places.forEach(([column = 0, row = 0], bit) => {
				if (!(dots & (1 << bit))) return;
				context.beginPath();
				context.arc(x + (w * (column + 0.5)) / 2, y + (h * (row + 0.75)) / 4.5, 1.25, 0, Math.PI * 2);
				context.fill();
			});
			return true;
		}
		return false;
	};

	for (const [, width, , background, , column, row] of cells) {
		if (!background) continue;
		context.fillStyle = background;
		// A hair wider, so cells beside each other leave no seam.
		context.fillRect(column * w, row * h, width * w + 0.3, h + 0.3);
	}
	context.textBaseline = "alphabetic";
	for (const [text, width, foreground, , flags, column, row] of cells) {
		context.fillStyle = foreground;
		context.strokeStyle = foreground;
		const x = column * w;
		const y = row * h;
		if (text && text !== " " && !shape(text, x, y)) {
			context.font = `${flags & 2 ? "italic " : ""}${flags & 1 ? "700" : "400"} ${cell.font}px "Commit Mono", Menlo, "Apple Symbols", "Apple Color Emoji", monospace`;
			const drawn = context.measureText(text).width;
			// A glyph of another font may be wider than its cells, and is centered in them.
			const room = width * w;
			const shrink = drawn > room * 1.15 ? (room * 1.1) / drawn : 1;
			context.save();
			context.translate(x + (room - drawn * shrink) / 2, y + h * 0.73);
			context.scale(shrink, shrink);
			context.fillText(text, 0, 0);
			context.restore();
		}
		if (flags & 4) context.fillRect(x, y + h * 0.88, width * w, 1);
		if (flags & 8) context.fillRect(x, y + h * 0.5, width * w, 1);
	}
}

/** A terminal's screen as it was at a moment, to paint later. */
export type Screen = Parameters<typeof paint>[0];

export function screenOf(terminal: xterm.Terminal, theme: TerminalTheme): Screen {
	return {
		cells: paintedCells(terminal, theme),
		cols: terminal.cols,
		rows: terminal.rows,
		pane: theme.pane,
		cell: CELL,
	};
}

/** Paints screens in one Chrome, which starts with the first. */
export class ScreenPainter {
	#browser: Browser | undefined;
	#page: Page | undefined;

	async #ready(): Promise<Page> {
		if (this.#page) return this.#page;
		const chrome = installedChrome();
		if (!chrome) throw new Error("Pictures of the terminal UI are painted by Google Chrome, which is not installed");
		this.#browser = await chromium.launch({ executablePath: chrome.path, headless: true });
		const page = await this.#browser.newPage({ deviceScaleFactor: 1, viewport: { width: 2000, height: 1600 } });
		const face = (file: string, weight: number, style: string) => {
			const path = join(FONT_FOLDER, `CommitMono-${file}.otf`);
			if (!existsSync(path)) return "";
			const data = readFileSync(path).toString("base64");
			return `@font-face { font-family: "Commit Mono"; font-weight: ${weight}; font-style: ${style}; src: url(data:font/otf;base64,${data}); }`;
		};
		await page.setContent(
			`<style>${face("Regular", 400, "normal")}${face("Bold", 700, "normal")}${face("Italic", 400, "italic")}${face("BoldItalic", 700, "italic")}
			body { margin: 0 } canvas { display: block }</style><canvas></canvas>`,
		);
		await page.evaluate(() =>
			Promise.all(
				["400 15px", "700 15px", "italic 400 15px", "italic 700 15px"].map((font) =>
					document.fonts.load(`${font} "Commit Mono"`),
				),
			),
		);
		this.#page = page;
		return page;
	}

	/** Writes a picture of what a terminal shows now. */
	write(terminal: xterm.Terminal, theme: TerminalTheme, path: string): Promise<void> {
		return this.paint(screenOf(terminal, theme), path);
	}

	async paint(screen: Screen, path: string): Promise<void> {
		const page = await this.#ready();
		await page.evaluate(paint, screen);
		const picture = await page.evaluate(() => (document.querySelector("canvas") as HTMLCanvasElement).toDataURL());
		writeFileSync(path, Buffer.from(picture.slice(picture.indexOf(",") + 1), "base64"));
	}

	async close(): Promise<void> {
		await this.#browser?.close();
	}
}
