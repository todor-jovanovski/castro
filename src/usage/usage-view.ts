// /usage's screen (the spec's "Usage"): the limit windows of every subscription you are logged in to, whatever the
// provider, each as a meter with the share used, the time already gone in the window behind it and when it resets, with
// the plan where the provider tells it. It asks the providers as it opens, and r asks again. It is one pi-tui
// component, which the agent shows over its transcript.

import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { Sheet } from "../tui/hollow.ts";
import { type Line, run } from "../tui/ink.ts";
import { ago, resetText } from "../tui/meters.ts";
import { breath, Motion } from "../tui/motion.ts";
import { twoEnds } from "../tui/overlay-parts.ts";
import { mixed, type Paint } from "../tui/tones.ts";
import { meterLines } from "../tui/usage-meters.ts";
import { isLimited, type ProviderLimits } from "./limit-windows.ts";

/** One subscription you are logged in to, with what is known of its limit windows. */
export interface UsageEntry {
	provider: string;
	/** The account's name, or the provider's, as pi shows it, for a login that is no account. */
	name: string;
	/** The provider's name as pi shows it, beside an account's name. */
	service?: string;
	limits?: ProviderLimits;
	/** Whether its usage endpoint is being asked. */
	refreshing: boolean;
	/** Why its numbers are missing or old, when they are. */
	note?: { text: string; error: boolean };
	/** Whether the session's model is on it. */
	current: boolean;
}

export interface UsageSource {
	entries(): UsageEntry[];
	/** Asks every provider for new numbers: those a minute old, or all of them when forced. */
	refresh(force: boolean): void;
	/** Calls back when anything may have changed; returns how to stop. */
	watch(changed: () => void): () => void;
}

export interface UsageViewOptions {
	source: UsageSource;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	/** How many rows the view may take. */
	height: () => number;
	now?: () => number;
}

const MAX_BAR = 40;

/** The limit windows of a subscription in one line each, as text, for where no screen can show them. */
export function usageLines(entries: readonly UsageEntry[], now: number): string[] {
	if (entries.length === 0) return ["You are logged in to no subscription; /login adds one."];
	return entries.map((entry) => {
		const windows = (entry.limits?.windows ?? []).map(
			(window) =>
				`${window.label} ${Math.round(window.used)}%${window.resetsAt === undefined ? "" : ` (resets ${resetText(window.resetsAt, now)})`}`,
		);
		const about = [entry.service, entry.limits?.plan].filter(Boolean).join(", ");
		const what = windows.length > 0 ? windows.join(", ") : (entry.note?.text ?? "no numbers yet");
		return `${entry.name}${about ? ` (${about})` : ""}: ${what}`;
	});
}

export class UsageView implements Component {
	readonly #options: UsageViewOptions;
	readonly #sheet = new Sheet();
	readonly #now: () => number;
	readonly #motion: Motion;
	readonly #stopWatching: () => void;
	#entries: UsageEntry[] = [];
	#scroll = 0;

	constructor(options: UsageViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#motion = new Motion(options.requestRender);
		this.#refresh();
		this.#stopWatching = options.source.watch(() => {
			this.#refresh();
			options.requestRender();
		});
		options.source.refresh(false);
	}

	dispose(): void {
		this.#stopWatching();
		this.#motion.dispose();
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key));
	}

	#refresh(): void {
		this.#entries = this.#options.source.entries();
	}

	handleInput(data: string): void {
		const typed = decodePrintableKey(data) ?? data;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) {
			this.#options.close();
			return;
		}
		if (typed === "r") {
			this.#options.source.refresh(true);
			this.#refresh();
		} else if (matchesKey(data, "up") || typed === "k") {
			this.#scroll = Math.max(0, this.#scroll - 1);
		} else if (matchesKey(data, "down") || typed === "j") {
			this.#scroll++;
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const count = this.#entries.length;
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "Usage",
				right: paint.fg(paint.tones.muted, `${count} subscription${count === 1 ? "" : "s"}`),
				keys: [
					["r", "ask again"],
					["esc", "close"],
				],
				most: this.#options.height(),
			},
			(inner, room) => {
				const body = this.#body(paint, inner, this.#now());
				this.#scroll = Math.max(0, Math.min(this.#scroll, body.length + 2 - room));
				return ["", ...body, ""].slice(this.#scroll, this.#scroll + room);
			},
		);
	}

	#body(paint: Paint, width: number, now: number): string[] {
		const { text, soft, muted, faint, line, works, asks, failed } = paint.tones;
		if (this.#entries.length === 0) {
			return [
				paint.fg(soft, "You are logged in to no subscription."),
				paint.fg(faint, "Log in with /login, and its limit windows show here."),
			];
		}
		const labelWidth = Math.max(
			4,
			...this.#entries.flatMap((entry) => (entry.limits?.windows ?? []).map((window) => window.label.length)),
		);
		// The room the reset times take, so the bars end in one column.
		const barWidth = Math.max(8, Math.min(MAX_BAR, width - labelWidth - 4 - 5 - 13));
		const lines: string[] = [];
		for (const entry of this.#entries) {
			if (lines.length > 0) lines.push("");
			if (entry.refreshing) this.#motion.breathe(80);
			const left: Line = [
				run(entry.name, text, { bold: true }),
				run([entry.service, entry.limits?.plan].map((each) => (each ? ` · ${each}` : "")).join(""), muted),
				run(isLimited(entry.limits, now) ? "  limit reached" : "", failed),
			];
			const right: Line = [
				run(entry.current ? "this session's  " : "", asks),
				entry.refreshing
					? run("asking", mixed(line, works, 0.4 + 0.6 * breath(this.#motion.now)))
					: run(entry.limits?.updated ? `${ago(entry.limits.updated, now)} ago` : "", faint),
			];
			lines.push(twoEnds(paint, left, right, width));
			const windows = entry.limits?.windows ?? [];
			lines.push(
				...meterLines(paint, this.#motion, windows, now, { barWidth, resets: true, scope: entry.provider, labelWidth }),
			);
			if (entry.note) lines.push(paint.fg(entry.note.error ? failed : faint, entry.note.text));
			else if (windows.length === 0 && !entry.refreshing) lines.push(paint.fg(faint, "No numbers yet."));
		}
		return lines;
	}
}
