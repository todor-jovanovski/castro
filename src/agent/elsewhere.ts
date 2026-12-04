// What the other open sessions need of you, for the agent's footer: how many wait for an answer, so you notice one
// while you work in another, and open the orchestrator.
import { mkdirSync, watch } from "node:fs";
import { homedir } from "node:os";
import { confirmOpenSessions, openSessions, openSessionsDir } from "../sessions/open-sessions.ts";

/** How often agents that are gone, which leave no event, are noticed. */
const SWEEP_MS = 5000;
const SETTLE_MS = 100;

export class Elsewhere {
	readonly #home: string;
	readonly #onChange: () => void;
	readonly #stop: () => void;
	#waiting = 0;
	#disposed = false;

	constructor(onChange: () => void, home: string = homedir()) {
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
		return this.#waiting;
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
		const waiting = openSessions(this.#home).filter(
			(record) => record.pid !== process.pid && record.state === "waiting",
		).length;
		if (waiting === this.#waiting) return;
		this.#waiting = waiting;
		this.#onChange();
	}
}
