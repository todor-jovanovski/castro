// Transitions in Castro's terminal UI: values glide to where they change to, colors fade, and a spinner turns while
// something works. Frames run only while something moves, at about 30 a second, and stop once it settles, so a still
// screen costs nothing, and each frame redraws only what changed, since pi's renderer writes only the lines that differ.

export function easeOutCubic(t: number): number {
	return 1 - (1 - t) ** 3;
}

/** A number that moves to a new value over a short while, rather than jumping to it. */
export class Glide {
	readonly #duration: number;
	#from: number;
	#to: number;
	#start = 0;

	constructor(value: number, durationMs = 450) {
		this.#from = value;
		this.#to = value;
		this.#duration = durationMs;
	}

	get target(): number {
		return this.#to;
	}

	/** Moves it to a value from where it is now; says until when it moves, or undefined if it stays. */
	set(value: number, now: number): number | undefined {
		if (value === this.#to) return undefined;
		this.#from = this.value(now);
		this.#to = value;
		this.#start = now;
		return now + this.#duration;
	}

	/** Puts it at a value at once. */
	jump(value: number): void {
		this.#from = value;
		this.#to = value;
	}

	value(now: number): number {
		const t = this.#duration === 0 ? 1 : (now - this.#start) / this.#duration;
		if (t >= 1) return this.#to;
		return this.#from + (this.#to - this.#from) * easeOutCubic(Math.max(0, t));
	}
}

/** How far a fade that started at a time has gone, from 0 to 1. */
export function fadeAt(start: number, durationMs: number, now: number): number {
	return Math.min(1, Math.max(0, (now - start) / durationMs));
}

const GLIDE_FRAME_MS = 33;
const SPIN_FRAME_MS = 80;

/** Runs frames while anything moves, and stops once nothing does. */
export class Frames {
	readonly #onFrame: () => void;
	readonly #now: () => number;
	readonly #holds = new Set<string>();
	#until = 0;
	#timer: NodeJS.Timeout | undefined;
	#disposed = false;

	constructor(onFrame: () => void, now: () => number = Date.now) {
		this.#onFrame = onFrame;
		this.#now = now;
	}

	/** Runs frames until a time, as a glide or a fade needs. */
	until(time: number | undefined): void {
		if (time === undefined || time <= this.#until) return;
		this.#until = time;
		this.#schedule();
	}

	/** Keeps frames running while held, as a spinner needs, at a slower pace. */
	hold(key: string, on: boolean): void {
		if (on === this.#holds.has(key)) return;
		if (on) this.#holds.add(key);
		else this.#holds.delete(key);
		this.#schedule();
	}

	dispose(): void {
		this.#disposed = true;
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	#schedule(): void {
		if (this.#disposed || this.#timer) return;
		const now = this.#now();
		if (now >= this.#until && this.#holds.size === 0) return;
		this.#timer = setTimeout(
			() => {
				this.#timer = undefined;
				this.#onFrame();
				this.#schedule();
			},
			now < this.#until ? GLIDE_FRAME_MS : SPIN_FRAME_MS,
		);
		this.#timer.unref();
	}
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** The spinner's frame at a time. */
export function spinnerFrame(now: number): string {
	return SPINNER[Math.floor(now / SPIN_FRAME_MS) % SPINNER.length] ?? "⠋";
}

/** A slow pulse between 0 and 1, for a mark that breathes while something waits for you. */
export function pulse(now: number, periodMs = 1600): number {
	return (1 - Math.cos((2 * Math.PI * (now % periodMs)) / periodMs)) / 2;
}
