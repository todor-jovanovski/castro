// What the orchestrator shows, read from the files agents share: their open sessions' records, the limit windows they
// learned, and every project's open tasks. It watches their folders, and checks every second for agents that are gone,
// which leave no event; each read asks only whether the agents' pids exist, and which castro has each pid is confirmed
// in the background. The tasks are read again as their folders change, and now and then.
import { existsSync, mkdirSync, readdirSync, watch } from "node:fs";
import { homedir } from "node:os";
import { projectsDir } from "../editor/workspace.ts";
import { limitWindowsDir, type ProviderLimits, readProviderLimits } from "../usage/limit-windows.ts";
import { confirmOpenSessions, openSessions, openSessionsDir } from "./open-sessions.ts";
import type { ProjectTasks } from "./overview.ts";
import type { SessionsSource } from "./sessions-view.ts";
import { projectTasks } from "./task-start.ts";

const SWEEP_MS = 1000;
/** How often the tasks are read again, for changes their folders' events miss. */
const TASKS_SWEEP_MS = 10_000;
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
	let tasks: ProjectTasks[] | undefined;
	return {
		sessions: () => openSessions(home),
		limits: () => providerLimits(home),
		tasks: () => {
			tasks ??= projectTasks(home);
			return tasks;
		},
		watch(changed) {
			let stopped = false;
			// What changed shows at once; an agent that turns out to be gone, as macOS confirms in the background, goes then.
			const refresh = () => {
				if (stopped) return;
				changed();
				void confirmOpenSessions(home).then((went) => {
					if (went && !stopped) changed();
				});
			};
			let pending: NodeJS.Timeout | undefined;
			const soon = () => {
				if (pending) return;
				pending = setTimeout(() => {
					pending = undefined;
					refresh();
				}, SETTLE_MS);
			};
			const tasksChanged = () => {
				tasks = undefined;
				soon();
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
			const projects = projectsDir(home);
			if (existsSync(projects)) {
				try {
					const watcher = watch(projects, { persistent: false, recursive: true }, tasksChanged);
					watcher.on("error", () => watcher.close());
					watchers.push(watcher);
				} catch {}
			}
			const sweep = setInterval(refresh, SWEEP_MS);
			const tasksSweep = setInterval(tasksChanged, TASKS_SWEEP_MS);
			void confirmOpenSessions(home).then((went) => {
				if (went && !stopped) changed();
			});
			return () => {
				stopped = true;
				clearTimeout(pending);
				clearInterval(sweep);
				clearInterval(tasksSweep);
				for (const watcher of watchers) watcher.close();
			};
		},
	};
}
