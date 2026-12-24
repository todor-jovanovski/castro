// The agent's background commands on a screen of their own (the spec's "Background commands"): each with how it stands,
// and the end of the selected one's output as it writes it, where s stops it. The agent shows it over its transcript
// when you press Down in an empty message editor, or with /background.

import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { Sheet } from "../tui/hollow.ts";
import { type Line, mark, run } from "../tui/ink.ts";
import { ramp } from "../tui/light.ts";
import { Motion } from "../tui/motion.ts";
import { listRow, Notes, scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/tones.ts";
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
	/** How many rows the view may take. */
	height: () => number;
	now?: () => number;
}

/** How many rows the output takes at least, so a command's first lines do not make the screen jump. */
const MIN_OUTPUT_ROWS = 8;

export class BackgroundView implements Component {
	readonly #options: BackgroundViewOptions;
	readonly #sheet = new Sheet();
	readonly #now: () => number;
	readonly #motion: Motion;
	readonly #notes: Notes;
	readonly #stopWatching: () => void;
	#commands: BackgroundCommand[] = [];
	#selected: string | undefined;
	#scroll = 0;

	constructor(options: BackgroundViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#motion = new Motion(options.requestRender);
		this.#notes = new Notes(this.#motion);
		this.#refresh();
		this.#stopWatching = options.source.watch(() => {
			this.#refresh();
			options.requestRender();
		});
	}

	dispose(): void {
		this.#stopWatching();
		this.#motion.dispose();
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key));
	}

	get selected(): BackgroundCommand | undefined {
		return this.#commands.find((command) => command.id === this.#selected);
	}

	#refresh(): void {
		this.#commands = this.#options.source.commands();
		if (!this.selected) {
			// The first running command, or else the latest one.
			this.#selected = (this.#commands.find((command) => command.state === "running") ?? this.#commands[0])?.id;
		}
	}

	#move(step: number): void {
		const index = this.#commands.findIndex((command) => command.id === this.#selected);
		const next = Math.min(this.#commands.length - 1, Math.max(0, index + step));
		this.#selected = this.#commands[next]?.id;
	}

	handleInput(data: string): void {
		this.#motion.touch();
		const typed = decodePrintableKey(data) ?? data;
		const command = this.selected;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) {
			this.#options.close();
			return;
		}
		if (matchesKey(data, "up") || typed === "k") this.#move(-1);
		else if (matchesKey(data, "down") || typed === "j") this.#move(1);
		else if (typed === "s" && command) {
			if (command.state !== "running") this.#notes.say(`${command.id} is not running`);
			else {
				this.#notes.say(`Stopping ${command.id}…`);
				void this.#options.source.stop(command.id).then(() => {
					this.#notes.say(`Stopped ${command.id}`);
					this.#options.requestRender();
				});
			}
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { soft, muted, faint, line } = paint.tones;
		const running = this.#commands.filter((command) => command.state === "running").length;
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "In the background",
				right: paint.fg(muted, `${running} running · ${this.#commands.length - running} ended`),
				keys: [
					["↑↓", "choose"],
					["s", "stop it"],
					["esc", "close"],
				],
				said: this.#notes.text(paint),
				most: this.#options.height(),
			},
			(inner, room) => {
				if (this.#commands.length === 0)
					return [
						"",
						paint.fg(soft, "No commands run in the background."),
						paint.fg(faint, "The agent starts them with bash's run_in_background, and a key moves one there."),
						"",
					];
				// The list takes up to a third of the room, and the output of the one you are on the rest.
				const listRoom = Math.max(1, Math.min(this.#commands.length, Math.floor(room / 3)));
				const at = this.#commands.findIndex((command) => command.id === this.#selected);
				const shown = scrolled(this.#commands, at, listRoom, this.#scroll);
				this.#scroll = shown.scroll;
				const list = shown.rows.map((command) => ({
					text: this.#line(paint, command, inner),
					go: () => {
						this.#selected = command.id;
					},
				}));
				const output = this.#outputLines();
				// As tall as the output needs, from a few lines up to the rows it has.
				const outputRoom = Math.max(1, Math.min(room - list.length - 3, Math.max(MIN_OUTPUT_ROWS, output.length)));
				const body = output
					.slice(-outputRoom)
					.map((each) => `  ${paint.fg(muted, truncateToWidth(each, inner - 2, "…"))}`);
				if (body.length === 0) body.push(`  ${paint.fg(faint, "No output yet.")}`);
				while (body.length < outputRoom) body.push("");
				return ["", ...list, paint.fg(line, "─".repeat(inner)), ...body, ""];
			},
		);
	}

	#line(paint: Paint, command: BackgroundCommand, width: number): string {
		const { tones } = paint;
		const isHere = command.id === this.#selected;
		const isRunning = command.state === "running";
		// A running command's light breathes, and its time counts up.
		if (isRunning) this.#motion.wake(1000);
		const [ink, state] = isRunning
			? [ramp(tones.line, tones.works)(0.25 + 0.75 * this.#motion.breath(1400)), "running"]
			: command.state === "exited"
				? command.exitCode === 0
					? [tones.done, "exited 0"]
					: [tones.failed, `exited ${command.exitCode}`]
				: command.state === "stopped"
					? [tones.line, "stopped"]
					: [tones.failed, "failed"];
		const says: Line = [
			mark("● ", ink),
			run(command.id.padEnd(5), isHere ? tones.text : tones.soft, { bold: isHere }),
			run(state.padEnd(10), command.state === "failed" || (command.exitCode ?? 0) !== 0 ? tones.failed : tones.muted),
			run(`$ ${command.command.split("\n")[0]}`, isHere ? tones.text : tones.soft),
		];
		const took = duration((command.ended ?? this.#now()) - command.started);
		return listRow(paint, width, isHere, says, paint.fg(tones.faint, `${command.moved ? "moved · " : ""}${took}`));
	}

	/** The output of the command you are on, as lines of plain text. */
	#outputLines(): string[] {
		const command = this.selected;
		if (!command) return [];
		const output = plainOutput(this.#options.source.tail(command.id)).replace(/\n+$/, "");
		return output ? output.split("\n") : [];
	}
}
