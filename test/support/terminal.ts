// @xterm/headless is CommonJS that Node cannot read named exports from.
import xterm from "@xterm/headless";
import { type IPty, spawn } from "node-pty";

const { Terminal } = xterm;

export interface TerminalOptions {
	cwd: string;
	env: Record<string, string>;
	cols?: number;
	rows?: number;
	/** The colors it reports to a program that asks, as the pictures of Castro's terminal UI need; none by default. */
	colors?: ReportedColors;
	/** What it answers a program that asks about pictures by Kitty's protocol; nothing by default. */
	pictures?: ReportedPictures;
}

/** Whether a terminal takes a picture, and how large a cell is in pixels. */
export interface ReportedPictures {
	shown: boolean;
	cell: { width: number; height: number };
}

/** A terminal's colors, as `#rrggbb`. */
export interface ReportedColors {
	foreground: string;
	background: string;
	ansi: string[];
}

export interface TerminalExit {
	exitCode: number;
	signal?: number;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: a query starts with Esc.
const COLOR_QUERIES = /\x1b\](?:(10|11);\?|4;(\d+);\?)/g;

/** The answers to the color queries in a program's output (OSC 4, 10 and 11), which the headless xterm.js leaves. */
function colorReplies(data: string, colors: ReportedColors): string {
	const reply = (query: string, color: string) => {
		const [red, green, blue] = [1, 3, 5].map((at) => color.slice(at, at + 2));
		return `\x1b]${query};rgb:${red}${red}/${green}${green}/${blue}${blue}\x1b\\`;
	};
	return [...data.matchAll(COLOR_QUERIES)]
		.map(([, plain, index]) => {
			if (plain) return reply(plain, plain === "10" ? colors.foreground : colors.background);
			const color = colors.ansi[Number(index)];
			return color ? reply(`4;${index}`, color) : "";
		})
		.join("");
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: a query starts with Esc.
const PICTURE_QUERIES = /\x1b_Gi=(\d+),a=q[^\x1b]*\x1b\\|\x1b\[16t/g;

/** The answers to a program's questions whether the terminal takes a picture, and how large its cells are. */
function pictureReplies(data: string, { shown, cell }: ReportedPictures): string {
	return [...data.matchAll(PICTURE_QUERIES)]
		.map(([, id]) => {
			if (id === undefined) return `\x1b[6;${cell.height};${cell.width}t`;
			return `\x1b_Gi=${id};${shown ? "OK" : "EINVAL: unsupported format"}\x1b\\`;
		})
		.join("");
}

/**
 * A program running in a pseudo-terminal, with its output kept as a screen by a headless xterm.js, which also answers
 * the program's terminal queries as a real terminal would.
 */
export class TerminalSession {
	readonly exited: Promise<TerminalExit>;
	readonly #pty: IPty;
	readonly #terminal: xterm.Terminal;
	#running = true;
	#output = "";

	private constructor(pty: IPty, terminal: xterm.Terminal, { colors, pictures }: TerminalOptions) {
		this.#pty = pty;
		this.#terminal = terminal;
		pty.onData((data) => {
			this.#output += data;
			if (colors) pty.write(colorReplies(data, colors));
			if (pictures) pty.write(pictureReplies(data, pictures));
			terminal.write(data);
		});
		terminal.onData((data) => {
			if (this.#running) pty.write(data);
		});
		this.exited = new Promise((resolve) =>
			pty.onExit((exit) => {
				this.#running = false;
				resolve(exit);
			}),
		);
	}

	static start(command: string, args: string[], options: TerminalOptions): TerminalSession {
		const cols = options.cols ?? 120;
		const rows = options.rows ?? 40;
		const pty = spawn(command, args, {
			name: "xterm-256color",
			cols,
			rows,
			cwd: options.cwd,
			env: { TERM: "xterm-256color", ...options.env },
		});
		return new TerminalSession(pty, new Terminal({ cols, rows, allowProposedApi: true }), options);
	}

	/** The terminal behind the screen, for its cells' colors. */
	get xterm(): xterm.Terminal {
		return this.#terminal;
	}

	/** Everything the program wrote, escape sequences included, such as the hyperlinks the screen does not show. */
	output(): string {
		return this.#output;
	}

	/** The visible screen, one line per row, without trailing spaces. */
	screen(): string {
		const buffer = this.#terminal.buffer.active;
		const lines: string[] = [];
		for (let row = 0; row < this.#terminal.rows; row++) {
			lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
		}
		return lines.join("\n");
	}

	async waitForScreen(expected: string | RegExp, timeoutMs = 10_000): Promise<string> {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const screen = this.screen();
			if (typeof expected === "string" ? screen.includes(expected) : expected.test(screen)) return screen;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		throw new Error(`The screen never showed ${expected}; it shows:\n${this.screen()}`);
	}

	/** Waits until the screen has not changed for a while, as once the program has drawn all it had to. */
	async waitForStillScreen(stillMs = 300, timeoutMs = 10_000): Promise<string> {
		const deadline = Date.now() + timeoutMs;
		let screen = this.screen();
		let since = Date.now();
		while (Date.now() - since < stillMs) {
			if (Date.now() > deadline) throw new Error(`The screen never stopped changing; it shows:\n${screen}`);
			await new Promise((resolve) => setTimeout(resolve, 50));
			const now = this.screen();
			if (now !== screen) {
				screen = now;
				since = Date.now();
			}
		}
		return screen;
	}

	/** Where text last appears on the screen, as 1-based row and column, the way terminals number cells. */
	find(text: string): { row: number; column: number } | undefined {
		const lines = this.screen().split("\n");
		const row = lines.findLastIndex((line) => line.includes(text));
		if (row === -1) return undefined;
		return { row: row + 1, column: (lines[row] ?? "").lastIndexOf(text) + 1 };
	}

	/** Clicks a cell with the left button, sent as the SGR mouse report a terminal sends to a program tracking clicks. */
	click(at: { row: number; column: number }, { ctrl = false }: { ctrl?: boolean } = {}): void {
		const button = ctrl ? 16 : 0;
		this.write(`\x1b[<${button};${at.column};${at.row}M\x1b[<${button};${at.column};${at.row}m`);
	}

	async waitForExit(timeoutMs = 20_000): Promise<TerminalExit> {
		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new Error(`The program did not exit in ${timeoutMs} ms; the screen shows:\n${this.screen()}`)),
				timeoutMs,
			);
		});
		try {
			return await Promise.race([this.exited, timeout]);
		} finally {
			clearTimeout(timer);
		}
	}

	write(data: string): void {
		if (!this.#running) throw new Error("The program in the terminal has exited");
		this.#pty.write(data);
	}

	resize(cols: number, rows: number): void {
		this.#terminal.resize(cols, rows);
		this.#pty.resize(cols, rows);
	}

	dispose(): void {
		if (this.#running) this.#pty.kill();
		this.#terminal.dispose();
	}
}
