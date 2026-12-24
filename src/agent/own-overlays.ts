// Castro's own sheets over the agent's transcript, such as /task, /idea and /lessons: where they show, their colors, and
// the folder of files they list, read again as it changes. They open upward from where the message box is, over the
// page rather than in it, so nothing in it moves. pi reports every custom component an extension shows as a prompt
// waiting for you, which Castro passes on to herdr and the orchestrator as waiting; these sheets ask you nothing, so
// their prompt events are told apart and left out.
import { existsSync, watch } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { Component, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { easeOut, Motion } from "../tui/motion.ts";
import type { Paint } from "../tui/tones.ts";
import { look } from "./look/look.ts";

/** How long the flag outlives an overlay, for pi's events about its end, which it emits a moment later. */
const AFTERWARDS_MS = 50;
const HEIGHT_SHARE = 0.8;
/** How long a sheet takes to open. */
const OPENS_MS = 200;
/** How often an overlay reads its list again, for changes its folder's events miss. */
const REREAD_MS = 2000;

/** Where Castro's sheets show: over the message box, with the foot below them, however many lines that has. */
export const SHEET = {
	overlay: true,
	overlayOptions: {
		width: "100%" as const,
		anchor: "bottom-center" as const,
		get margin() {
			return { bottom: look().footHeight };
		},
	},
};

type Sheet = Component & { dispose?(): void };

/** A sheet as it opens: its frame rises from the message box, as light spreads. */
class Rising implements Component {
	readonly #sheet: Sheet;
	readonly #motion: Motion;

	constructor(sheet: Sheet, requestRender: () => void) {
		this.#sheet = sheet;
		this.#motion = new Motion(requestRender);
		this.#motion.still = look().isStill;
	}

	get wantsKeyRelease(): boolean | undefined {
		return this.#sheet.wantsKeyRelease;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse?.({ ...event, y: event.y - 1, height: event.height - 1 }) ?? undefined;
	}

	render(width: number): string[] {
		// With air above it, so it stands apart from the page's words.
		const lines = ["", ...this.#sheet.render(width)];
		const share = this.#motion.settled("open", true, OPENS_MS, true);
		const tall = Math.max(4, Math.round(lines.length * easeOut(share)));
		return tall >= lines.length ? lines : [...lines.slice(0, 2), ...lines.slice(lines.length - tall + 2)];
	}

	handleInput(data: string): void {
		this.#sheet.handleInput?.(data);
	}

	invalidate(): void {
		this.#sheet.invalidate();
	}

	dispose(): void {
		this.#motion.dispose();
		this.#sheet.dispose?.();
	}
}

/** Has a sheet open over the message box. */
export function rising(tui: TUI, sheet: Sheet): Component {
	return new Rising(sheet, () => tui.requestRender());
}

let shown = 0;

/** Shows one of Castro's own overlays, whose prompt events say nothing of the session. */
export async function showOwnOverlay<T>(show: () => Promise<T>): Promise<T> {
	shown++;
	try {
		return await show();
	} finally {
		await sleep(AFTERWARDS_MS);
		shown--;
	}
}

/** Whether a prompt event is one of Castro's own overlays'. */
export function isOwnOverlay(kind: string): boolean {
	return kind === "custom" && shown > 0;
}

let question: string | undefined;

/** Shows a component that asks you something, with what it asks, as a dialog's title says it, for the open session. */
export async function askWithComponent<T>(asking: string, show: () => Promise<T>): Promise<T> {
	question = asking;
	try {
		return await show();
	} finally {
		question = undefined;
	}
}

/** What a prompt event asks: its title, or what a component Castro shows asks. */
export function promptQuestion(kind: string, title: string | undefined): string | undefined {
	return title ?? (kind === "custom" ? question : undefined);
}

/** How many rows a sheet may take, in a terminal with so many, at least the least it needs. */
export function sheetHeight(rows: number, least: number): number {
	return Math.min(Math.max(least, Math.floor(rows * HEIGHT_SHARE)), rows - 2);
}

/** How many rows there are for what takes the message box's place, with a line of the page left above it. */
export function roomOverPage(rows: number): number {
	return Math.max(8, rows - look().footHeight - 2);
}

/** The colors a sheet draws in, as they are now. */
export const sheetPaint = (): Paint => look().paint;

/** Calls back when a folder's files may have changed, by its events where it exists and now and then; returns how to stop. */
export function watchFolder(dir: string, changed: () => void): () => void {
	let watcher: ReturnType<typeof watch> | undefined;
	if (existsSync(dir)) {
		try {
			watcher = watch(dir, { persistent: false, recursive: true }, changed);
			watcher.on("error", () => watcher?.close());
		} catch {}
	}
	const timer = setInterval(changed, REREAD_MS);
	timer.unref();
	return () => {
		watcher?.close();
		clearInterval(timer);
	};
}
