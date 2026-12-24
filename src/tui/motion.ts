// Things that move in Castro's terminal UI: values that glide to where they changed to, how long ago something changed,
// each under a name, and what breathes. What draws asks while it draws, and frames go on only while something it asked
// for still moves, so a still screen costs nothing, and pi's renderer writes only the lines that changed.
const FRAME_MS = 33;
/** The pace of what goes on and on, as the light around the message box while the agent works. */
const FLOW_MS = 50;
/** The pace of what only breathes. */
const BREATH_MS = 80;
/** The least between two frames where nobody is taken to look. */
const SLOW_FRAME_MS = 110;
/** How often times count on where nothing moves. */
const COUNT_MS = 1000;
/** How long what goes on and on does so after the last thing you did, where it may rest. */
const AWAKE_MS = 30_000;

export const easeOut = (share: number): number => 1 - (1 - share) ** 3;

interface Going {
	from: number;
	to: number;
	at: number;
	ms: number;
}

let isStillEverywhere = false;

/** Has nothing move anywhere, as `motion = false` in the settings asks; called before anything is drawn. */
export function standStill(): void {
	isStillEverywhere = true;
}

export class Motion {
	/** Without motion everything is where it goes at once. */
	still = isStillEverywhere;
	/** Whether frames come at a slower pace, as in a pane that does not have the keyboard. */
	isSlow = false;
	/**
	 * Whether what goes on and on comes to rest half a minute after the last thing you did, as a question does that may
	 * wait for hours, in one of many panes. Only the agent's own work goes on without you.
	 */
	rests = true;
	readonly #onFrame: () => void;
	readonly #clock: () => number;
	#now: number | undefined;
	#timer: NodeJS.Timeout | undefined;
	/** When the next frame is due. */
	#due = Number.POSITIVE_INFINITY;
	#asked = 0;
	/** When you did something last. */
	#touched: number;
	#disposed = false;
	readonly #glides = new Map<string, Going>();
	readonly #values = new Map<string, { value: unknown; at: number }>();
	readonly #held = new Map<string, unknown>();

	constructor(onFrame: () => void, clock: () => number = () => performance.now()) {
		this.#onFrame = onFrame;
		this.#clock = clock;
		this.#touched = clock();
	}

	/** The time of the frame being drawn: the same for everything drawn in one go. */
	get now(): number {
		if (this.#now === undefined) {
			this.#now = this.#clock();
			queueMicrotask(() => {
				this.#now = undefined;
			});
		}
		return this.#now;
	}

	/** How often more frames were asked for, by which what draws knows whether something in it moves. */
	get asked(): number {
		return this.#asked;
	}

	/** Asks for another frame, as long as something moves for some more ms. */
	keep(ms = FRAME_MS): void {
		if (ms > 0) this.#ask(Math.min(ms, FRAME_MS));
	}

	/** Asks for one more frame in so many ms, as when a time that shows is another. */
	wake(ms: number): void {
		this.#ask(ms);
	}

	/** Takes note that you did something, so what rests moves again. */
	touch(): void {
		const isWoken = this.isResting && !this.still;
		this.#touched = this.now;
		if (isWoken) this.#ask(0);
	}

	/** Whether nothing goes on and on now. */
	get isResting(): boolean {
		return this.still || (this.rests && this.now - this.#touched >= AWAKE_MS);
	}

	/** Asks for another frame at the pace of something that goes on and on, whose time counts on where nothing moves. */
	flow(): void {
		if (this.still) this.#ask(COUNT_MS);
		else if (!this.isResting) this.#ask(FLOW_MS);
	}

	/** A slow breath between 0 and 1 that goes on and on, and rests at its height. */
	breath(ms?: number): number {
		if (this.still) return 1;
		const { now } = this;
		if (this.rests && lastHeight(now, ms) - this.#touched >= AWAKE_MS) return 1;
		this.#ask(BREATH_MS);
		return breath(now, ms);
	}

	#ask(wanted: number): void {
		if (this.#disposed) return;
		this.#asked++;
		const ms = this.isSlow ? Math.max(wanted, SLOW_FRAME_MS) : wanted;
		const due = this.now + ms;
		if (this.#timer && due >= this.#due - 1) return;
		clearTimeout(this.#timer);
		this.#due = due;
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			this.#due = Number.POSITIVE_INFINITY;
			this.#now = undefined;
			this.#onFrame();
		}, ms);
		this.#timer.unref();
	}

	dispose(): void {
		this.#disposed = true;
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	/** A number on its way to where it changed to; one that is new starts at `start`. */
	glide(name: string, to: number, ms = 200, start = to): number {
		const now = this.now;
		let glide = this.#glides.get(name);
		if (!glide) {
			glide = { from: start, to, at: now, ms };
			this.#glides.set(name, glide);
		}
		const at = (each: Going) => {
			const share = each.ms <= 0 ? 1 : Math.min(1, (now - each.at) / each.ms);
			return each.from + (each.to - each.from) * easeOut(share);
		};
		if (glide.to !== to) {
			glide = { from: at(glide), to, at: now, ms };
			this.#glides.set(name, glide);
		}
		if (this.still) return to;
		if (glide.from !== to && now - glide.at < glide.ms) this.keep(glide.ms - (now - glide.at));
		return at(glide);
	}

	/**
	 * How much of a change is over, from 0 as the value changes to 1 once it has settled. A value asked for the first
	 * time has settled, unless `first` says that it is a change too.
	 */
	settled(name: string, value: unknown, ms: number, first = false): number {
		const now = this.now;
		const known = this.#values.get(name);
		if (!known) {
			this.#values.set(name, { value, at: first ? now : Number.NEGATIVE_INFINITY });
			if (!first) return 1;
		} else if (known.value !== value) {
			known.value = value;
			known.at = now;
		}
		if (this.still) return 1;
		const since = now - (this.#values.get(name)?.at ?? 0);
		if (since >= ms) return 1;
		this.keep(ms - since);
		return Math.max(0, since / ms);
	}

	/** How long ago a value changed, in ms, or was first asked for. */
	age(name: string, value: unknown): number {
		const known = this.#values.get(name);
		if (known && known.value === value) return this.now - known.at;
		this.#values.set(name, { value, at: this.now });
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

/** How long a breath takes. */
const LONG_MS = 1800;

/** A slow breath between 0 and 1. */
export function breath(now: number, ms = LONG_MS): number {
	return (1 - Math.cos((2 * Math.PI * (now % ms)) / ms)) / 2;
}

/** When a breath was at its height last. */
const lastHeight = (now: number, ms = LONG_MS): number => now - ((now + ms / 2) % ms);
