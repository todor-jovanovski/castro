// Which branch switches a session made itself (the spec's "Tasks and sessions"). git reports every switch in a
// checkout, whoever made it, so Castro reads the branch before and after each command the session runs, its agent's
// tool calls and your ! commands: a switch while one of them runs is the session's own, which its task records, and one
// between them was made elsewhere, as by another agent in the same checkout, which is told to you and the agent so
// nothing is committed onto another task's branch. A switch elsewhere while a command of the session runs is taken
// for the session's own, since nothing tells them apart.

export interface BranchSwitch {
	from: string | undefined;
	to: string | undefined;
}

export interface BranchWatchEvents {
	own(change: BranchSwitch): void;
	elsewhere(change: BranchSwitch): void;
}

export class BranchWatch {
	readonly #read: () => string | undefined;
	readonly #events: BranchWatchEvents;
	#known: string | undefined;
	#running = 0;
	#before: string | undefined;

	constructor(read: () => string | undefined, events: BranchWatchEvents) {
		this.#read = read;
		this.#events = events;
		this.#known = read();
	}

	get branch(): string | undefined {
		return this.#known;
	}

	/** A command of the session starts: a switch since the last one ended was made elsewhere. */
	started(): void {
		if (this.#running === 0) {
			this.check();
			this.#before = this.#known;
		}
		this.#running++;
	}

	/** A command of the session ends: once none runs, a switch since the first of them started is the session's own. */
	ended(): void {
		if (this.#running === 0) return;
		this.#running--;
		if (this.#running > 0) return;
		const now = this.#read();
		this.#known = now;
		if (now !== this.#before) this.#events.own({ from: this.#before, to: now });
	}

	/** Ends whatever the session left running, as a run that settles without every tool's result. */
	settle(): void {
		if (this.#running === 0) return;
		this.#running = 1;
		this.ended();
	}

	/** Looks at the branch, as when git's HEAD changes: a switch while no command of the session runs is elsewhere's. */
	check(): void {
		if (this.#running > 0) return;
		const now = this.#read();
		if (now === this.#known) return;
		const from = this.#known;
		this.#known = now;
		this.#events.elsewhere({ from, to: now });
	}
}
