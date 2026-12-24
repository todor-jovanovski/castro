// One lamp in a dark room: its light falls on the word Castro, on the dots of the dark around it, and on whatever is
// written there. Letters let little light through, so the word throws shadows, all but its O, which is the lantern the
// lamp is at home in.
import type { Color } from "@earendil-works/pi-tui";
import { mixed, type Tones } from "./tones.ts";

/** A place in the room. A cell is one wide and two high, so both directions measure the same. */
export interface Place {
	x: number;
	y: number;
}

/** The middle of a cell. */
export const middle = (column: number, line: number): Place => ({ x: column + 0.5, y: line * 2 + 1 });

export interface Word {
	art: string[];
	width: number;
	/** Where the O begins. */
	ring: number;
	/** The middle of the O, from the word's upper left. */
	home: Place;
}

const LARGE: Word = {
	art: [
		" ▗▟████▙▖   ▗▟████▙▖  ▗▟██████▙▖ ██████████ ████████▙▖   ▗▄▟███▙▄▖  ",
		"▗███▀▀███▖ ▗███▀▀███▖ ▐██▌  ▝▀▀▘ ▀▀▀▜██▛▀▀▀ ██▌   ▝██▌  ▟██▛▀▀▀▜██▙ ",
		"▐██▌  ▝▀▀▘ ▐██▌  ▐██▌ ▝███████▙▖    ▐██▌    ██▌   ▗██▌ ▐██▌     ▐██▌",
		"▐██▌  ▗▄▄▖ ▐████████▌  ▝▀▀▀▀▜██▌    ▐██▌    ████████▛▘ ▐██▌     ▐██▌",
		"▝███▄▄███▘ ▐██▌  ▐██▌ ▗▄▄▖  ▐██▌    ▐██▌    ██▌ ▝███▖   ▜██▙▄▄▄▟██▛ ",
		" ▝▜████▛▘  ▐██▌  ▐██▌ ▝▜██████▛▘    ▐██▌    ██▌   ▜██▖   ▝▀▜███▛▀▘  ",
	],
	width: 68,
	ring: 55,
	home: { x: 61.5, y: 6 },
};

const SMALL: Word = {
	art: [
		"▟██████ ▗▟███▙▖ ▟██████ ███████ █████▙▖ ▗▟███▙▖",
		"██▘     ██▘ ▝██ ██▄▄▄▄    ▐█▌   ██  ▝██ ██▘ ▝██",
		"██▖     ███████ ▀▀▀▀▜█▙   ▐█▌   █████▛▘ ██▖ ▗██",
		"▜██████ ██   ██ ██████▛   ▐█▌   ██  ▜█▙ ▝▜███▛▘",
	],
	width: 47,
	ring: 40,
	home: { x: 43.5, y: 4 },
};

const TINY: Word = {
	art: ["▄▀▀ ▄▀▄ ▄▀▀ ▀█▀ █▀▄ ▄▀▄", "▀▄▄ █▀█ ▄▄▀  █  █▀▄ ▀▄▀"],
	width: 23,
	ring: 20,
	home: { x: 21.5, y: 2 },
};

const WORDS = [LARGE, SMALL, TINY];

/** The largest word there is room for, if any. */
export function wordFor(width: number, lines: number): Word | undefined {
	return WORDS.find((word) => word.width <= width && word.art.length <= lines);
}

const QUARTERS: Record<string, string> = {
	"█": "1111",
	"▀": "1100",
	"▄": "0011",
	"▌": "1010",
	"▐": "0101",
	"▖": "0010",
	"▗": "0001",
	"▘": "1000",
	"▝": "0100",
	"▙": "1011",
	"▛": "1110",
	"▜": "1101",
	"▟": "0111",
};
/** How much of the light a letter takes for every column of it, and the O, which lets a little more through. */
const LETTER = 1;
const RING = 0.8;

/** What is in the light's way, in quarters of cells. */
function matterOf(word: Word): Float32Array {
	const matter = new Float32Array(word.width * 2 * word.art.length * 2);
	word.art.forEach((line, row) => {
		[...line].forEach((glyph, column) => {
			[...(QUARTERS[glyph] ?? "")].forEach((bit, quarter) => {
				if (bit !== "1") return;
				const at = (row * 2 + (quarter >> 1)) * word.width * 2 + column * 2 + (quarter & 1);
				matter[at] = column >= word.ring ? RING : LETTER;
			});
		});
	});
	return matter;
}
const MATTER = new Map(WORDS.map((word) => [word, matterOf(word)]));

/** The light of a lamp in a room with the word in it. */
export class Light {
	readonly #lamp: Place;
	readonly #word: Word;
	readonly #at: Place;
	readonly #matter: Float32Array;
	/** What was asked for already, as a lamp at rest lights a place the same in every frame. */
	readonly #known = new Map<number, number>();

	constructor(lamp: Place, word: Word, at: Place) {
		this.#lamp = lamp;
		this.#word = word;
		this.#at = at;
		this.#matter = MATTER.get(word) as Float32Array;
	}

	/** Whether it is the light of a lamp at a place, with the word where it is. */
	isOf(lamp: Place, word: Word, at: Place): boolean {
		const isSame = (one: Place, other: Place) => one.x === other.x && one.y === other.y;
		return word === this.#word && isSame(lamp, this.#lamp) && isSame(at, this.#at);
	}

	/** How much of the light gets to a place, from 0 to 1: `reach` is how far it goes, `density` how dark shadows are. */
	at(place: Place, reach: number, density: number): number {
		const name = (place.y * 4096 + place.x) * 1024 + reach;
		let falls = this.#known.get(name);
		if (falls === undefined) {
			falls = this.#falling(place, reach, density);
			this.#known.set(name, falls);
		}
		return falls;
	}

	#falling(place: Place, reach: number, density: number): number {
		const [dx, dy] = [this.#lamp.x - place.x, this.#lamp.y - place.y];
		const far = Math.hypot(dx, dy);
		const falls = Math.exp(-(far * far) / (reach * reach));
		if (falls < 0.04) return 0;
		if (far < 1) return falls;
		// A lamp is not a point, so its shadows are soft at their edges.
		let seen = 0;
		for (const aside of [-1, 0, 1])
			seen += Math.exp(-density * this.#between(place, dx - (dy / far) * aside, dy + (dx / far) * aside));
		return (falls * seen) / 3;
	}

	/** How much matter there is on the way from a place, in columns. */
	#between(from: Place, dx: number, dy: number): number {
		const [x, y] = [from.x - this.#at.x, from.y - this.#at.y];
		const [wide, high] = [this.#word.width, this.#word.art.length * 2];
		// Only the part of the way that leads through the word counts.
		let [start, end] = [0, 1];
		for (const [at, along, most] of [
			[x, dx, wide],
			[y, dy, high],
		] as const) {
			if (Math.abs(along) < 1e-6) {
				if (at < 0 || at >= most) return 0;
				continue;
			}
			const [one, other] = [-at / along, (most - at) / along];
			start = Math.max(start, Math.min(one, other));
			end = Math.min(end, Math.max(one, other));
		}
		const way = Math.hypot(dx, dy);
		let sum = 0;
		for (let gone = Math.max(start * way, 0.75); gone < end * way; gone++) {
			const share = gone / way;
			const column = Math.floor((x + dx * share) * 2);
			const row = Math.floor(y + dy * share);
			if (column >= 0 && column < wide * 2 && row >= 0 && row < high) sum += this.#matter[row * wide * 2 + column] ?? 0;
		}
		return sum;
	}
}

const STEPS = 48;
const ramps = new WeakMap<Tones, (share: number) => Color>();

/** The color of lit things by how much light falls on them: from the dark over shade, which is cool, to warm light. */
export function lit(tones: Tones): (share: number) => Color {
	let ramp = ramps.get(tones);
	if (!ramp) {
		const { lamp } = tones;
		const stops: [number, Color][] = [
			[0, tones.ground],
			[0.3, mixed(tones.ground, tones.accent, 0.45)],
			[0.64, tones.dark ? tones.asks : mixed(lamp, tones.asks, 0.35)],
			[1, lamp],
		];
		const colors = Array.from({ length: STEPS + 1 }, (_, step) => {
			const share = step / STEPS;
			const next = Math.max(
				1,
				stops.findIndex(([stop]) => stop >= share),
			);
			const [from, one] = stops[next - 1] as [number, Color];
			const [to, other] = stops[next] as [number, Color];
			return mixed(one, other, (share - from) / (to - from));
		});
		ramp = (share) => colors[Math.round(Math.min(1, Math.max(0, share)) * STEPS)] as Color;
		ramps.set(tones, ramp);
	}
	return ramp;
}

/** The lamp as it moves: it is carried to where it should be, soon but without a jerk. */
export class Lamp {
	place: Place;
	#speed: Place = { x: 0, y: 0 };
	#at: number;

	constructor(place: Place, now: number) {
		this.place = place;
		this.#at = now;
	}

	/** Whether it still moves enough to be seen. */
	isMoving(to: Place): boolean {
		return (
			Math.hypot(this.place.x - to.x, this.place.y - to.y) > 0.15 || Math.hypot(this.#speed.x, this.#speed.y) > 0.6
		);
	}

	put(place: Place, now: number): void {
		const seconds = (now - this.#at) / 1000;
		if (seconds > 0) this.#speed = { x: (place.x - this.place.x) / seconds, y: (place.y - this.place.y) / seconds };
		this.place = place;
		this.#at = now;
	}

	/** One step of a critically damped spring, exact for any length of time. */
	carry(to: Place, now: number, pace: number): void {
		const seconds = Math.max(0, now - this.#at) / 1000;
		this.#at = now;
		const rest = Math.exp(-pace * seconds);
		const along = (from: number, goal: number, speed: number): [number, number] => {
			const away = from - goal;
			const pull = speed + pace * away;
			return [goal + (away + pull * seconds) * rest, (speed - pace * pull * seconds) * rest];
		};
		const [x, vx] = along(this.place.x, to.x, this.#speed.x);
		const [y, vy] = along(this.place.y, to.y, this.#speed.y);
		this.place = { x, y };
		this.#speed = { x: vx, y: vy };
	}
}

/** A smooth way through some places, by how much of it is behind you. */
export function wayThrough(places: Place[]): (share: number) => Place {
	const points: Place[] = [];
	for (let at = 0; at < places.length - 1; at++) {
		const [before, from, to, after] = [places[at - 1] ?? places[at], places[at], places[at + 1], places[at + 2]].map(
			(place) => place ?? (places.at(-1) as Place),
		) as [Place, Place, Place, Place];
		const curve = (a: number, b: number, c: number, d: number, t: number) =>
			0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t ** 2 + (3 * b - a - 3 * c + d) * t ** 3);
		for (let part = 0; part < 24; part++) {
			const t = part / 24;
			points.push({ x: curve(before.x, from.x, to.x, after.x, t), y: curve(before.y, from.y, to.y, after.y, t) });
		}
	}
	points.push(places.at(-1) as Place);
	const lengths = [0];
	points.forEach((point, at) => {
		const last = points[at - 1];
		if (last) lengths.push((lengths[at - 1] ?? 0) + Math.hypot(point.x - last.x, point.y - last.y));
	});
	const whole = lengths.at(-1) ?? 0;
	return (share) => {
		const gone = Math.min(1, Math.max(0, share)) * whole;
		const next = Math.max(
			1,
			lengths.findIndex((length) => length >= gone),
		);
		const [from, to] = [points[next - 1], points[next]] as [Place, Place];
		const [start, end] = [lengths[next - 1] ?? 0, lengths[next] ?? 0];
		const part = end === start ? 0 : (gone - start) / (end - start);
		return { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
	};
}
