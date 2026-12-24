// What the other open sessions need of you, for the agent's terminal UI: how many wait for an answer, and each as it
// starts to, so you notice one while you work in another.
import { mkdirSync, watch } from "node:fs";
import { homedir } from "node:os";
import {
	confirmOpenSessions,
	type OpenSessionRecord,
	openSessions,
	openSessionsDir,
} from "../sessions/open-sessions.ts";

/** How often agents that are gone, which leave no event, are noticed. */
const SWEEP_MS = 5000;
const SETTLE_MS = 100;

export class Elsewhere {
	readonly #home: string;
	readonly #onChange: (began?: OpenSessionRecord) => void;
	readonly #stop: () => void;
	/** The sessions that wait, by what each waits for; none before they were first counted. */
	#waiting: Map<number, string | undefined> | undefined;
	#disposed = false;

	/** Calls back as it changes, with the session that began to wait if one did. */
	constructor(onChange: (began?: OpenSessionRecord) => void, home: string = homedir()) {
		this.#home = home;
		this.#onChange = onChange;
		let pending: NodeJS.Timeout | undefined;
		const soon = () => {
			if (pending) return;
			pending = setTimeout(() => {
				pending = undefined;
				this.#count();
			}, SETTLE_MS);
			pending.unref();
		};
		let watcher: ReturnType<typeof watch> | undefined;
		try {
			const dir = openSessionsDir(home);
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			watcher = watch(dir, { persistent: false }, soon);
			watcher.on("error", () => watcher?.close());
		} catch {
			watcher = undefined;
		}
		const sweep = setInterval(() => this.#count(), SWEEP_MS);
		sweep.unref();
		this.#stop = () => {
			clearTimeout(pending);
			clearInterval(sweep);
			watcher?.close();
		};
		this.#count();
	}

	/** How many other open sessions wait for your answer. */
	get waiting(): number {
		return this.#waiting?.size ?? 0;
	}

	dispose(): void {
		this.#disposed = true;
		this.#stop();
	}

	/** Counts again at once, and again once macOS has confirmed the agents, in the background, so the agent never waits. */
	#count(): void {
		if (this.#disposed) return;
		this.#recount();
		void confirmOpenSessions(this.#home).then((went) => {
			if (went && !this.#disposed) this.#recount();
		});
	}

	#recount(): void {
		const records = openSessions(this.#home).filter(
			(record) => record.pid !== process.pid && record.state === "waiting",
		);
		const before = this.#waiting;
		this.#waiting = new Map(records.map((record) => [record.pid, record.detail]));
		// One that waited as this one started is counted, not told.
		const began =
			before && records.find((record) => !before.has(record.pid) || before.get(record.pid) !== record.detail);
		if (began || before?.size !== records.length) this.#onChange(began);
	}
}
