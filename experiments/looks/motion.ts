// Things that move: values that glide to where they changed to, and how long ago something changed, each under a name.
// A look asks while it draws, and frames go on only while something it asked for still moves.
export const FRAME_MS = 33;
const SLOW_MS = 120;

export const easeOut = (share: number): number => 1 - (1 - share) ** 3;

export class Motion {
	/** With reduced motion everything is where it goes at once. */
	still = false;
	#now = 0;
	#until = 0;
	#pace = FRAME_MS;
	readonly #glides = new Map<string, { from: number; to: number; at: number; ms: number }>();
	readonly #values = new Map<string, { value: unknown; at: number }>();
	readonly #held = new Map<string, unknown>();

	begin(now: number): void {
		this.#now = now;
		this.#pace = SLOW_MS;
	}

	/** How long until the next frame: what only breathes needs fewer of them. */
	get pace(): number {
		return this.#pace;
	}

	/** Whether something still moves. */
	get moving(): boolean {
		return this.#until > this.#now;
	}

	keep(ms: number): void {
		this.#until = Math.max(this.#until, this.#now + ms);
		this.#pace = FRAME_MS;
	}

	/** Goes on, but at the pace of something that only breathes. */
	breathe(): void {
		this.#until = Math.max(this.#until, this.#now + SLOW_MS * 2);
	}

	/** A number on its way to where it changed to. */
	glide(name: string, to: number, ms = 200, start = to): number {
		let glide = this.#glides.get(name);
		if (!glide) {
			glide = { from: start, to, at: this.#now, ms };
			this.#glides.set(name, glide);
		}
		const at = (each: { from: number; to: number; at: number; ms: number }) => {
			const share = each.ms <= 0 ? 1 : Math.min(1, (this.#now - each.at) / each.ms);
			return each.from + (each.to - each.from) * easeOut(share);
		};
		if (glide.to !== to) {
			glide = { from: at(glide), to, at: this.#now, ms };
			this.#glides.set(name, glide);
		}
		if (this.still) return to;
		if (this.#now - glide.at < glide.ms) this.keep(glide.ms - (this.#now - glide.at));
		return at(glide);
	}

	/** How much of a change is over, from 0 as the value changes to 1 once it has settled. */
	settled(name: string, value: unknown, ms: number, first = false): number {
		const known = this.#values.get(name);
		if (!known) {
			this.#values.set(name, { value, at: first ? this.#now : Number.NEGATIVE_INFINITY });
			if (!first) return 1;
		} else if (known.value !== value) {
			known.value = value;
			known.at = this.#now;
		}
		if (this.still) return 1;
		const since = this.#now - (this.#values.get(name)?.at ?? 0);
		if (since >= ms) return 1;
		this.keep(ms - since);
		return Math.max(0, since / ms);
	}

	/** How long ago a value changed, in ms, or was first asked for. */
	age(name: string, value: unknown): number {
		const known = this.#values.get(name);
		if (known && known.value === value) return this.#now - known.at;
		this.#values.set(name, { value, at: this.#now });
		return 0;
	}

	/** Something that keeps its own state between frames, made as it is first asked for. */
	hold<T>(name: string, make: () => T): T {
		if (!this.#held.has(name)) this.#held.set(name, make());
		return this.#held.get(name) as T;
	}

	forget(prefix: string): void {
		for (const names of [this.#glides, this.#values, this.#held]) {
			for (const name of names.keys()) if (name.startsWith(prefix)) names.delete(name);
		}
	}
}

/** A slow breath between 0 and 1. */
export function breath(now: number, ms = 1800): number {
	return (1 - Math.cos((2 * Math.PI * (now % ms)) / ms)) / 2;
}
