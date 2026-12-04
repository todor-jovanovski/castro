// The agent's background commands on a screen of their own (the spec's "Background commands"): each with how it stands,
// and the end of the selected one's output as it writes it, where s stops it. The agent shows it over its transcript
// when you press Down in an empty message editor, or with /background.

import { type Component, decodePrintableKey, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Frames, spinnerFrame } from "../tui/motion.ts";
import type { Paint } from "../tui/palette.ts";
import type { BackgroundCommand } from "./commands.ts";
import { duration, plainOutput } from "./describe.ts";

export interface BackgroundSource {
	/** The commands, the latest first. */
	commands(): BackgroundCommand[];
	/** The end of a command's output. */
	tail(id: string): string;
	stop(id: string): Promise<unknown>;
	/** Calls back when anything may have changed; returns how to stop. */
	watch(changed: () => void): () => void;
}

export interface BackgroundViewOptions {
	source: BackgroundSource;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	/** How many rows the view has. */
	height: () => number;
	/** Whether to draw a frame around it, as over the agent's transcript. */
	framed?: boolean;
	now?: () => number;
}

const NOTE_MS = 3000;
/** How many rows the output takes at least, so a command's first lines do not make the screen jump. */
const MIN_OUTPUT_ROWS = 8;

export class BackgroundView implements Component {
	readonly #options: BackgroundViewOptions;
	readonly #now: () => number;
	readonly #frames: Frames;
	readonly #stopWatching: () => void;
	#commands: BackgroundCommand[] = [];
	#selected: string | undefined;
	#note: { text: string; at: number } | undefined;

	constructor(options: BackgroundViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#frames = new Frames(options.requestRender, this.#now);
		this.#refresh();
		this.#stopWatching = options.source.watch(() => {
			this.#refresh();
			options.requestRender();
		});
	}

	dispose(): void {
		this.#stopWatching();
		this.#frames.dispose();
	}

	invalidate(): void {}

	get selected(): BackgroundCommand | undefined {
		return this.#commands.find((command) => command.id === this.#selected);
	}

	#refresh(): void {
		this.#commands = this.#options.source.commands();
		if (!this.selected) {
			// The first running command, or else the latest one.
			this.#selected = (this.#commands.find((command) => command.state === "running") ?? this.#commands[0])?.id;
		}
		// A running command's spinner turns, and its time counts up.
		this.#frames.hold(
			"running",
			this.#commands.some((command) => command.state === "running"),
		);
	}

	#move(step: number): void {
		const index = this.#commands.findIndex((command) => command.id === this.#selected);
		const next = Math.min(this.#commands.length - 1, Math.max(0, index + step));
		this.#selected = this.#commands[next]?.id;
	}

	#say(text: string): void {
		const now = this.#now();
		this.#note = { text, at: now };
		this.#frames.until(now + NOTE_MS);
	}

	handleInput(data: string): void {
		const typed = decodePrintableKey(data) ?? data;
		const command = this.selected;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) {
			this.#options.close();
			return;
		}
		if (matchesKey(data, "up") || typed === "k") this.#move(-1);
		else if (matchesKey(data, "down") || typed === "j") this.#move(1);
		else if (typed === "s" && command) {
			if (command.state !== "running") this.#say(`${command.id} is not running`);
			else {
				this.#say(`Stopping ${command.id}…`);
				void this.#options.source.stop(command.id).then(() => {
					this.#say(`Stopped ${command.id}`);
					this.#options.requestRender();
				});
			}
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		if (!this.#options.framed) return this.#content(paint, width, this.#options.height());
		const { highlightHigh } = paint.colors;
		const inner = Math.max(10, width - 2);
		const side = paint.fg(highlightHigh, "│");
		const lines = this.#content(paint, inner, this.#options.height() - 2).map((line) => {
			const pad = Math.max(0, inner - visibleWidth(line));
			return `${side}${line}${" ".repeat(pad)}${side}`;
		});
		return [
			paint.fg(highlightHigh, `╭${"─".repeat(inner)}╮`),
			...lines,
			paint.fg(highlightHigh, `╰${"─".repeat(inner)}╯`),
		];
	}

	#content(paint: Paint, width: number, rows: number): string[] {
		const now = this.#now();
		const { iris, subtle, muted, text, highlightMed, gold } = paint.colors;
		const running = this.#commands.filter((command) => command.state === "running").length;
		const title = ` ${paint.style("◆", { fg: iris })} ${paint.style("castro", { fg: iris, bold: true })} ${paint.fg(subtle, "background")}`;
		const counted = paint.fg(subtle, `${running} running · ${this.#commands.length - running} ended`);
		const header = [
			`${title}${" ".repeat(Math.max(1, width - visibleWidth(title) - visibleWidth(counted) - 1))}${counted}`,
			paint.fg(highlightMed, "─".repeat(width)),
		];
		const note = this.#note && now - this.#note.at < NOTE_MS ? this.#note.text : "";
		const keys = [
			["↑↓", "select"],
			["s", "stop"],
			["q", "close"],
		]
			.map(([key, what]) => `${paint.fg(text, key as string)} ${paint.fg(muted, what as string)}`)
			.join(paint.fg(muted, " · "));
		const footer = [paint.fg(highlightMed, "─".repeat(width)), ` ${keys}${note ? `   ${paint.fg(gold, note)}` : ""}`];
		const room = Math.max(3, Math.max(6, rows) - header.length - footer.length);
		if (this.#commands.length === 0) {
			const empty = [
				"",
				`   ${paint.fg(subtle, "No commands run in the background.")}`,
				`   ${paint.fg(muted, "The agent starts them with bash's run_in_background, and a key moves one there.")}`,
			];
			return [...header, ...empty, ...footer].map((line) => truncateToWidth(line, width, ""));
		}
		// The list takes up to a third of the room, and the selected command's output the rest.
		const listRoom = Math.max(1, Math.min(this.#commands.length, Math.floor(room / 3)));
		const index = Math.max(
			0,
			this.#commands.findIndex((command) => command.id === this.#selected),
		);
		const first = Math.min(Math.max(0, index - listRoom + 1), Math.max(0, this.#commands.length - listRoom));
		const list = this.#commands.slice(first, first + listRoom).map((command) => this.#line(paint, command, width, now));
		// As tall as the output needs, from a few lines up to the rows it has.
		const outputRoom = Math.min(room - list.length - 1, Math.max(MIN_OUTPUT_ROWS, this.#outputLines().length));
		const output = this.#output(paint, width, outputRoom);
		return [...header, ...list, paint.fg(highlightMed, "╌".repeat(width)), ...output, ...footer].map((line) =>
			truncateToWidth(line, width, ""),
		);
	}

	#line(paint: Paint, command: BackgroundCommand, width: number, now: number): string {
		const { iris, foam, love, subtle, muted, text } = paint.colors;
		const selected = command.id === this.#selected;
		const mark = selected ? paint.fg(iris, "▌") : " ";
		const [glyph, color, state] =
			command.state === "running"
				? [spinnerFrame(now), iris, "running"]
				: command.state === "exited"
					? command.exitCode === 0
						? ["✓", foam, "exited 0"]
						: ["✗", love, `exited ${command.exitCode}`]
					: command.state === "stopped"
						? ["■", subtle, "stopped"]
						: ["✗", love, "failed"];
		const took = duration((command.ended ?? now) - command.started);
		const right = `${paint.fg(muted, command.moved ? "moved · " : "")}${paint.fg(subtle, took)}`;
		const lead = ` ${mark} ${paint.fg(color, glyph)} ${paint.fg(selected ? text : subtle, command.id.padEnd(4))} ${paint.fg(color, state.padEnd(9))} `;
		const room = Math.max(8, width - visibleWidth(lead) - visibleWidth(right) - 2);
		const shown = paint.fg(selected ? text : subtle, truncateToWidth(`$ ${command.command}`, room, "…"));
		const left = `${lead}${shown}`;
		return `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1))}${right}`;
	}

	/** The selected command's output, as lines of plain text. */
	#outputLines(): string[] {
		const command = this.selected;
		if (!command) return [];
		const output = plainOutput(this.#options.source.tail(command.id)).replace(/\n+$/, "");
		return output ? output.split("\n") : [];
	}

	#output(paint: Paint, width: number, room: number): string[] {
		const { muted, subtle } = paint.colors;
		if (!this.selected || room <= 0) return [];
		const shown = this.#outputLines().slice(-room);
		const body = shown.map((line) => `   ${paint.fg(subtle, truncateToWidth(line, Math.max(1, width - 4), "…"))}`);
		if (body.length === 0) body.push(`   ${paint.fg(muted, "No output yet.")}`);
		while (body.length < room) body.push("");
		return body;
	}
}
