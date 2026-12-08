// Castro's own overlays over the agent's transcript, such as /task, /idea and /lessons: where they show, their colors,
// and the folder of files they list, read again as it changes. pi reports every custom component an extension shows as
// a prompt waiting for you, which Castro passes on to herdr and the orchestrator as waiting; these overlays ask you
// nothing, so their prompt events are told apart and left out.
import { existsSync, watch } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Paint, palette } from "../tui/palette.ts";

/** How long the flag outlives an overlay, for pi's events about its end, which it emits a moment later. */
const AFTERWARDS_MS = 50;
const HEIGHT_SHARE = 0.8;
/** How often an overlay reads its list again, for changes its folder's events miss. */
const REREAD_MS = 2000;

/** Where Castro's overlays show: centered, over most of the transcript. */
export const OVERLAY = {
	overlay: true,
	overlayOptions: { width: "90%" as const, maxHeight: "80%" as const, anchor: "center" as const },
};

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

/** How many rows an overlay takes, in a terminal with so many, at least the least it needs. */
export function overlayHeight(rows: number, least: number): number {
	return Math.max(least, Math.floor(rows * HEIGHT_SHARE));
}

export function paintOf(ctx: ExtensionContext): Paint {
	return new Paint(palette(ctx.ui.theme.appearance), ctx.ui.theme.getColorMode());
}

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
