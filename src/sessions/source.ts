// What the orchestrator shows, read from the files agents share: their open sessions' records and the limit windows
// they learned. It watches both folders, and checks every second for agents that are gone, which leave no event.
import { mkdirSync, readdirSync, watch } from "node:fs";
import { homedir } from "node:os";
import { limitWindowsDir, type ProviderLimits, readProviderLimits } from "../usage/limit-windows.ts";
import { openSessions, openSessionsDir } from "./open-sessions.ts";
import type { SessionsSource } from "./sessions-view.ts";

const SWEEP_MS = 1000;
/** How long the source gathers file events before it reads again, as one write raises several. */
const SETTLE_MS = 40;

export function providerLimits(home: string = homedir()): ProviderLimits[] {
	let entries: string[];
	try {
		entries = readdirSync(limitWindowsDir(home));
	} catch {
		return [];
	}
	return entries
		.filter((entry) => entry.endsWith(".json"))
		.flatMap((entry) => readProviderLimits(entry.slice(0, -".json".length), home) ?? [])
		.filter((limits) => limits.windows.length > 0)
		.sort((a, b) => a.provider.localeCompare(b.provider));
}

export function fileSessionsSource(home: string = homedir()): SessionsSource {
	return {
		sessions: () => openSessions(home),
		limits: () => providerLimits(home),
		watch(changed) {
			let pending: NodeJS.Timeout | undefined;
			const soon = () => {
				if (pending) return;
				pending = setTimeout(() => {
					pending = undefined;
					changed();
				}, SETTLE_MS);
			};
			const watchers = [openSessionsDir(home), limitWindowsDir(home)].flatMap((dir) => {
				try {
					// Yours alone, as the agents make it, since it holds their sockets.
					mkdirSync(dir, { recursive: true, mode: 0o700 });
					const watcher = watch(dir, { persistent: false }, soon);
					watcher.on("error", () => watcher.close());
					return [watcher];
				} catch {
					return [];
				}
			});
			const sweep = setInterval(changed, SWEEP_MS);
			return () => {
				clearTimeout(pending);
				clearInterval(sweep);
				for (const watcher of watchers) watcher.close();
			};
		},
	};
}
