// pi reports every custom component an extension shows as a prompt waiting for you, which Castro passes on to herdr and
// the orchestrator as waiting. Castro's own overlays, such as /sessions, ask you nothing, so their prompt events are
// told apart and left out.
import { setTimeout as sleep } from "node:timers/promises";

/** How long the flag outlives an overlay, for pi's events about its end, which it emits a moment later. */
const AFTERWARDS_MS = 50;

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
