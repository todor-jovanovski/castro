// /usage's screen (the spec's "Usage"): the limit windows of every subscription you are logged in to, whatever the
// provider, each as a meter with the share used, the time already gone in the window behind it and when it resets, with
// the plan where the provider tells it. It asks the providers as it opens, and r asks again. It is one pi-tui
// component, which the agent shows over its transcript.

import { type Component, decodePrintableKey, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { ago, resetText } from "../tui/meters.ts";
import { Frames, spinnerFrame } from "../tui/motion.ts";
import type { Paint } from "../tui/palette.ts";
import { LimitMeters } from "../tui/usage-meters.ts";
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
	/** How many rows the view has. */
	height: () => number;
	/** Whether to draw a frame around it, as over the agent's transcript. */
	framed?: boolean;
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
	readonly #now: () => number;
	readonly #frames: Frames;
	readonly #meters: LimitMeters;
	readonly #stopWatching: () => void;
	#entries: UsageEntry[] = [];
	#scroll = 0;

	constructor(options: UsageViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#frames = new Frames(options.requestRender, this.#now);
		this.#meters = new LimitMeters(this.#frames);
		this.#refresh();
		this.#stopWatching = options.source.watch(() => {
			this.#refresh();
			options.requestRender();
		});
		options.source.refresh(false);
	}

	dispose(): void {
		this.#stopWatching();
		this.#frames.dispose();
	}

	invalidate(): void {}

	#refresh(): void {
		this.#entries = this.#options.source.entries();
		this.#frames.hold(
			"spinner",
			this.#entries.some((entry) => entry.refreshing),
		);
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
		const { iris, subtle, muted, text, highlightMed } = paint.colors;
		const count = this.#entries.length;
		const title = ` ${paint.style("◆", { fg: iris })} ${paint.style("castro", { fg: iris, bold: true })} ${paint.fg(subtle, "usage")}`;
		const counted = paint.fg(subtle, `${count} subscription${count === 1 ? "" : "s"}`);
		const header = [
			`${title}${" ".repeat(Math.max(1, width - visibleWidth(title) - visibleWidth(counted) - 1))}${counted}`,
			paint.fg(highlightMed, "─".repeat(width)),
		];
		const keys = [
			["r", "ask again"],
			["q", "close"],
		]
			.map(([key, what]) => `${paint.fg(text, key as string)} ${paint.fg(muted, what as string)}`)
			.join(paint.fg(muted, " · "));
		const footer = [paint.fg(highlightMed, "─".repeat(width)), ` ${keys}`];
		const body = [...this.#body(paint, width, now), ""];
		// As tall as it needs, up to the rows it has.
		const room = Math.max(1, Math.min(body.length, Math.max(4, rows) - header.length - footer.length));
		this.#scroll = Math.max(0, Math.min(this.#scroll, Math.max(0, body.length - room)));
		const shown = body.slice(this.#scroll, this.#scroll + room);
		return [...header, ...shown, ...footer].map((line) => truncateToWidth(line, width, ""));
	}

	#body(paint: Paint, width: number, now: number): string[] {
		const { subtle, muted, text, love, foam, gold } = paint.colors;
		if (this.#entries.length === 0) {
			return [
				"",
				`   ${paint.fg(subtle, "You are logged in to no subscription.")}`,
				`   ${paint.fg(muted, "Log in with /login, and its limit windows show here.")}`,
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
			lines.push("");
			const name = paint.style(entry.name, { fg: text, bold: true });
			const service = entry.service ? paint.fg(subtle, ` · ${entry.service}`) : "";
			const plan = entry.limits?.plan ? paint.fg(subtle, ` · ${entry.limits.plan}`) : "";
			const limited = isLimited(entry.limits, now) ? paint.fg(love, " · limit reached") : "";
			const status = entry.refreshing
				? paint.fg(foam, `${spinnerFrame(now)} asking`)
				: entry.limits?.updated
					? paint.fg(muted, `${ago(entry.limits.updated, now)} ago`)
					: "";
			const here = entry.current ? `${paint.fg(gold, "this session")}${status ? paint.fg(muted, " · ") : ""}` : "";
			const left = ` ${name}${service}${plan}${limited}`;
			const right = `${here}${status}`;
			lines.push(`${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 1))}${right}`);
			const windows = entry.limits?.windows ?? [];
			for (const meter of this.#meters.render(paint, windows, now, {
				barWidth,
				resets: true,
				scope: entry.provider,
				labelWidth,
			})) {
				lines.push(`   ${meter}`);
			}
			if (entry.note) lines.push(`   ${paint.fg(entry.note.error ? love : muted, entry.note.text)}`);
			else if (windows.length === 0 && !entry.refreshing) lines.push(`   ${paint.fg(muted, "No numbers yet.")}`);
		}
		return lines;
	}
}
