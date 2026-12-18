// The questions Castro asks you once a run has ended, such as the finishing dialog (the spec's "Context renewal"). They
// need no model, so they never hold a handoff, which needs the prompt cache while it is warm: a handoff due as the run
// ends goes first, and they are asked in the continued session; one that comes while a question is open, as before an
// idle session's cache expires, sets it aside, and it is asked again there as you left it.

export interface AfterRunQuestion<Context> {
	/** Asks it; resolves once it is answered, or, when the signal sets it aside, with the question to ask again as it was. */
	ask(ctx: Context, signal: AbortSignal): Promise<AfterRunQuestion<Context> | undefined>;
}

export interface AfterRunHooks {
	/** A question set aside came back to be asked again, which may be after the handoff that set it aside ended. */
	returned: () => void;
	failed: (error: Error) => void;
}

export class AfterRunQuestions<Context> {
	readonly #hooks: AfterRunHooks;
	readonly #waiting: AfterRunQuestion<Context>[] = [];
	readonly #open = new Set<AbortController>();

	constructor(hooks: AfterRunHooks) {
		this.#hooks = hooks;
	}

	/** How many questions are open, which a handoff sets aside rather than waits for. */
	get open(): number {
		return this.#open.size;
	}

	/** How many questions wait to be asked. */
	get waiting(): number {
		return this.#waiting.length;
	}

	/** Leaves a question to be asked once the run's handoffs are decided. */
	add(question: AfterRunQuestion<Context>): void {
		this.#waiting.push(question);
	}

	/** Asks every question that waits. */
	askWaiting(ctx: Context): void {
		for (const question of this.#waiting.splice(0)) this.#ask(ctx, question);
	}

	/** Closes the open questions, each of which waits to be asked again once it has closed. */
	setAside(): void {
		for (const controller of this.#open) controller.abort();
	}

	/** Forgets the questions that wait, as the agent quits. */
	clear(): void {
		this.#waiting.length = 0;
	}

	#ask(ctx: Context, question: AfterRunQuestion<Context>): void {
		const controller = new AbortController();
		this.#open.add(controller);
		question.ask(ctx, controller.signal).then(
			(again) => {
				this.#open.delete(controller);
				if (!again) return;
				this.#waiting.push(again);
				this.#hooks.returned();
			},
			(error: Error) => {
				this.#open.delete(controller);
				this.#hooks.failed(error);
			},
		);
	}
}
