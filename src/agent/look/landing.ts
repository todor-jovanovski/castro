// The landing, a new session's first page: a dark room with one lamp in it. The lamp comes up out of the message box,
// wakes what is written on its way, goes along under the word Castro and is at home in its O. From there it goes where
// you look: to the pointer, to a task you go to, and down into the box as soon as you write.
import type { Color, TuiMouseEvent } from "@earendil-works/pi-tui";
import { cut, filled, Joined, type Line, mark, type Row, row, run, width, wrapped } from "../../tui/ink.ts";
import { Lamp, Light, lit, middle, type Place, type Word, wayThrough, wordFor } from "../../tui/lamp.ts";
import { inLight } from "../../tui/light.ts";
import { breath, type Motion } from "../../tui/motion.ts";
import { mixed, type Paint, type Tones } from "../../tui/tones.ts";
import type { MouseAnswer } from "./pi-screen.ts";

/** Where words begin, after the gutter. */
const LEFT = 3;
/** How long the lamp is on its way at first, and how long the room stays as it leaves. */
const OPENING = 1900;
const LEAVING = 600;
/** How long the lamp stays with the pointer once that rests. */
const POINTING = 2500;
/** How long it breathes after the last thing you did, and at what pace. */
const AWAKE = 30_000;
const BREATH_MS = 120;
/** What shows of a letter that no light falls on, at its head and at its foot. */
const SHADE = [0.24, 0.17] as const;
const LETTERS = { reach: 31, density: 0.18 };
const DOTS = { reach: 27, density: 0.3, most: 0.66 };
/** How many cells the names of tasks take, and the squares of their plans. */
const NAME = 22;
const MOST_SQUARES = 12;

/** An open task, as the first page of a session shows it. */
export interface HomeTask {
	name: string;
	done: number;
	total: number;
	goal: string;
	when: string;
}

/** What the first page knows of the project. */
export interface Home {
	/** Your first name. */
	you?: string;
	tasks: HomeTask[];
	recent: { when: string; did: string }[];
}

/** What it is asked for more with: lines about Castro and what it loaded, in place of the project's. */
export interface About {
	title: string;
	lines: [name: string, says: string][];
}

/** What the landing is drawn from. */
export interface LandingView {
	width: number;
	/** How many lines it has, and how many of them show, as the message box may take the last ones. */
	lines: number;
	shown: number;
	paint: Paint;
	motion: Motion;
	/** Whether something is written in the message box. */
	isWriting: boolean;
	about: About | undefined;
}

interface Written {
	line: Line;
	task?: number;
}

/** A plan's steps as squares, those done filled, or in numbers where there are many. */
export function squares(done: number, total: number): string {
	if (total === 0) return "";
	return total > MOST_SQUARES ? `${done}/${total}` : "▪".repeat(done) + "▫".repeat(total - done);
}

const under = (line: Line): Line => [mark(" ".repeat(LEFT)), ...line];

interface Room {
	/** All its lines, and those above what is written in it. */
	lines: number;
	above: number;
	word: Word | undefined;
	top: number;
	written: Written[];
	home: Place;
	box: Place;
}

/** The lamp and what it has woken, from the first frame of the landing on. */
interface Scene {
	lamp: Lamp;
	born: number;
	isOpening: boolean;
	/** When the lamp came home. */
	home: number;
	/** When it first came by a column of the word, and by a line of what is written. */
	columns: Map<number, number>;
	lines: Map<number, number>;
}

function openingWay(room: Room): (share: number) => Place {
	const { word, top, box, home, above } = room;
	if (!word) return wayThrough([box, home]);
	const beneath = (top + word.art.length) * 2;
	return wayThrough([
		box,
		{ x: 1.5, y: above * 2 + 2 },
		{ x: LEFT + 3, y: beneath + 4 },
		{ x: LEFT + word.width * 0.42, y: beneath + 2.5 },
		{ x: LEFT + word.width * 0.8, y: beneath + 2.5 },
		home,
	]);
}

export class Landing {
	home: Home = { tasks: [], recent: [] };
	/** The task you are on before the first message, if you went to one. */
	task: number | undefined;
	#pointer: { column: number; line: number; at: number } | undefined;
	#scene: Scene | undefined;
	/** When the first message was sent, as the room is left. */
	#left: number | undefined;
	#rows: Row[] = [];
	#light: Light | undefined;

	/** Forgets the room, as a new session has one of its own. */
	reset(): void {
		this.#scene = undefined;
		this.#left = undefined;
		this.#pointer = undefined;
		this.task = undefined;
	}

	/** Goes to the next task or the one before; says whether there is any. */
	goTo(step: 1 | -1): boolean {
		const { tasks } = this.home;
		if (tasks.length === 0) return false;
		const from = this.task ?? (step === 1 ? -1 : 0);
		this.task = (from + step + tasks.length) % tasks.length;
		return true;
	}

	handleMouse(event: TuiMouseEvent, now: number): MouseAnswer {
		if (event.type === "move") {
			this.#pointer = { column: event.x, line: event.y, at: now };
			return { handled: true, render: true };
		}
		if (event.type !== "click" || event.button !== "left") return undefined;
		const act = this.#rows[event.y]?.act;
		if (!act) return undefined;
		act(event.x);
		return { handled: true };
	}

	/** What the room has under the word, as much of it as there is room for. */
	#written({ paint, about, width: wide }: LandingView, room: number): Written[] {
		const { tones } = paint;
		const { you, tasks, recent } = this.home;
		const hour = new Date().getHours();
		const time = hour < 5 ? "Still up" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
		if (about) {
			const names = Math.max(...about.lines.map(([name]) => width([run(name)]))) + 3;
			return [
				{ line: under([run(about.title, tones.text, { bold: true })]) },
				{ line: [] },
				...about.lines.flatMap(([name, says]) =>
					wrapped([run(says, tones.muted)], Math.max(10, wide - LEFT - names - 1)).map(
						(line, at): Written => ({ line: under([run((at === 0 ? name : "").padEnd(names), tones.soft), ...line]) }),
					),
				),
			].slice(0, Math.max(1, room));
		}
		const hasBegun = tasks.length > 0 || recent.length > 0;
		const hello = under([run(`${time}${you ? `, ${you}` : ""}.`, tones.text, { bold: true })]);
		const asks = run(`  ${hasBegun ? "Where do we go on?" : "Where do we start?"}`, tones.muted);
		const greeting: Written[] = [{ line: width([...hello, asks]) < wide ? [...hello, asks] : hello }];
		const names = Math.min(NAME, Math.max(12, ...tasks.map((task) => task.name.length)) + 2);
		const steps = Math.max(0, ...tasks.map((task) => squares(task.done, task.total).length)) + 2;
		const listed = tasks.map((task, index): Written => {
			const here = this.task === index;
			const name = cut([run(task.name)], names - 1)
				.map((one) => one.t)
				.join("");
			const line: Line = [
				mark(" "),
				mark(here ? "◆" : "◇", here ? tones.lamp : tones.faint),
				mark(" "),
				run(name.padEnd(names), here ? tones.text : tones.soft, { bold: here }),
				run(squares(task.done, task.total).padEnd(steps), tones.muted),
				run(task.goal, here ? tones.soft : tones.muted),
			];
			const when = run(`  ${task.when}`, tones.faint);
			return { task: index, line: width([...line, when]) < wide ? [...line, when] : cut(line, wide - 1) };
		});
		const lately = recent.map(
			(each): Written => ({ line: under([run(each.when.padEnd(11), tones.faint), run(each.did, tones.faint)]) }),
		);
		const parts = [greeting, listed, lately].filter((part) => part.length > 0);
		const joined = (some: Written[][]) => some.flatMap((part, at) => (at > 0 ? [{ line: [] }, ...part] : part));
		// What says least goes first where there is no room: the latest sessions, then the greeting.
		for (const [some, least] of [
			[parts, 9],
			[[greeting, listed].filter((part) => part.length > 0), 4],
			[[listed.length > 0 ? listed : greeting], 0],
		] as const) {
			const all = joined([...some]);
			if (all.length + least <= room) return all;
		}
		return joined([listed.length > 0 ? listed : greeting]).slice(0, room);
	}

	#roomOf(view: LandingView): Room {
		const { lines } = view;
		const texts = this.#written(view, lines);
		const above = Math.max(0, lines - texts.length);
		const word = wordFor(view.width - LEFT - 1, above - 2);
		const spare = above - (word?.art.length ?? 0);
		const top = Math.max(Math.floor(spare * 0.45), spare - 14);
		// The box begins below the empty line that is under the room.
		const box = { x: 2.5, y: (lines + 1) * 2 + 1 };
		const home = word ? { x: LEFT + word.home.x, y: top * 2 + word.home.y } : box;
		return { lines, above, word, top, written: texts, home, box };
	}

	/** Where the lamp should be now. */
	#wanted({ isWriting, motion }: LandingView, room: Room): Place {
		if (this.#left !== undefined || isWriting) return room.box;
		if (this.task !== undefined) {
			const line = room.written.findIndex((each) => each.task === this.task);
			if (line >= 0) return middle(1, room.above + line);
		}
		const pointer = this.#pointer;
		if (pointer && motion.now - pointer.at < POINTING) {
			motion.wake(Math.max(50, POINTING - (motion.now - pointer.at)));
			if (pointer.line < room.above) return middle(pointer.column, pointer.line);
			if (room.written[pointer.line - room.above]?.task !== undefined) return middle(1, pointer.line);
		}
		return room.home;
	}

	#moved(view: LandingView, room: Room): Scene {
		const { motion } = view;
		const { now, still } = motion;
		this.#scene ??= {
			lamp: new Lamp(still ? room.home : room.box, now),
			born: now,
			isOpening: !still,
			home: still ? 0 : now,
			columns: new Map(),
			lines: new Map(),
		};
		const scene = this.#scene;
		const { lamp } = scene;
		const goal = this.#wanted(view, room);
		const since = now - scene.born;
		if (still) {
			lamp.place = goal;
			return scene;
		}
		const before = lamp.place;
		// Whatever you do comes before the way the lamp takes by itself.
		if (scene.isOpening && (goal !== room.home || since >= OPENING)) {
			scene.isOpening = false;
			scene.home = now;
		}
		if (scene.isOpening) {
			const share = since / OPENING;
			lamp.put(openingWay(room)(share * share * (3 - 2 * share)), now);
		} else lamp.carry(goal, now, 11);
		const { place } = lamp;
		const wake = (woken: Map<number, number>, from: number, to: number) => {
			for (let at = Math.floor(Math.min(from, to)); at <= Math.ceil(Math.max(from, to)); at++)
				if (!woken.has(at)) woken.set(at, now);
		};
		if (scene.isOpening) {
			wake(scene.lines, before.y / 2, place.y / 2);
			if (place.y < room.above * 2) wake(scene.columns, before.x, place.x + 2);
		} else {
			wake(scene.lines, 0, room.lines);
			wake(scene.columns, 0, view.width);
		}
		if (scene.isOpening || lamp.isMoving(goal)) motion.keep();
		else lamp.place = goal;
		return scene;
	}

	#lightOf(lamp: Place, word: Word, at: Place): Light {
		if (!this.#light?.isOf(lamp, word, at)) this.#light = new Light(lamp, word, at);
		return this.#light;
	}

	/** How much of the lamp is in the message box, from 0 to 1. */
	lampInBox(view: LandingView): number {
		if (view.motion.still) return view.isWriting ? 1 : 0;
		const room = this.#roomOf(view);
		const { place } = this.#moved(view, room).lamp;
		const far = Math.hypot(place.x - room.box.x, place.y - room.box.y);
		return Math.exp(-(far * far) / 30);
	}

	/** The room's lines from one on, `left` being how much is left of it as the lamp leaves. */
	#drawn(view: LandingView, from: number, left: number): Row[] {
		const { motion, paint } = view;
		const { tones } = paint;
		const { now } = motion;
		const room = this.#roomOf(view);
		const scene = this.#moved(view, room);
		const { place } = scene.lamp;
		const { word, top, above } = room;
		const ink = lit(tones);
		const isHome = Math.hypot(place.x - room.home.x, place.y - room.home.y) < 1.4;
		const quiet = now - Math.max(scene.home, this.#pointer?.at ?? 0);
		const breathes = isHome && !motion.still && quiet < AWAKE;
		if (breathes) motion.wake(BREATH_MS);
		// As the lamp comes home, the O flares up, and then it breathes.
		const flare = isHome && !scene.isOpening ? 0.4 * Math.exp(-(now - scene.home) / 280) : 0;
		if (flare > 0.01) motion.keep();
		const power = Math.min(1, (now - scene.born) / 260 + (motion.still ? 1 : 0)) * left;
		const breathing = breathes ? 0.95 + 0.05 * breath(quiet, 3600) : 1;
		const woken = (at: number | undefined, ms: number) => {
			if (motion.still) return 1;
			const share = at === undefined ? 0 : Math.min(1, (now - at) / ms);
			if (at !== undefined && share < 1) motion.keep();
			return share;
		};

		const rows: Row[] = [];
		const reach = DOTS.reach + Math.max(0, view.width - 110) / 8;
		const light = word && this.#lightOf(place, word, { x: LEFT, y: top * 2 });
		const lampAt = { column: Math.floor(place.x), line: Math.floor(place.y / 2) };
		for (let line = from; line < Math.min(above, room.lines); line++) {
			const joined = new Joined();
			for (let column = 0; column < view.width; column++) {
				const glyph = word?.art[line - top]?.[column - LEFT];
				const spot = middle(column, line);
				if (light && word && glyph && glyph !== " ") {
					const falls = light.at(spot, LETTERS.reach, LETTERS.density) * power * breathing;
					const burns = column - LEFT >= word.ring ? flare : 0;
					const [head, foot] = SHADE;
					const rest = head + ((foot - head) * (line - top)) / (word.art.length - 1);
					const shade = rest * woken(scene.columns.get(column), 450) * left;
					joined.add(glyph, ink(shade + (1 - rest) * falls + burns), { mark: true });
					continue;
				}
				// At home the lamp is the O, whose ring burns, and there is nothing in it.
				if (!isHome && column === lampAt.column && line === lampAt.line) {
					joined.add("◆", mixed(tones.ground, tones.lamp, power), { mark: true });
					continue;
				}
				const inRing = word !== undefined && glyph !== undefined && column - LEFT >= word.ring;
				const falls =
					light && !inRing && (column - LEFT) % 2 === 0 ? DOTS.most * light.at(spot, reach, DOTS.density) * power : 0;
				if (falls < 0.05) joined.add(" ", undefined, { mark: true });
				else joined.add("·", ink(falls), { mark: true });
			}
			rows.push(row(joined.line));
		}
		room.written.forEach((each, index) => {
			const line = above + index;
			if (line < from) return;
			const shows = woken(scene.lines.get(line), 500) * Math.max(0, 1 - (1 - left) * 2.4);
			// On its way through the gutter the lamp goes in front of the marks.
			const passes = lampAt.line === line && lampAt.column < LEFT;
			const lamp = [mark(" ".repeat(Math.max(0, lampAt.column))), mark("◆", mixed(tones.ground, tones.lamp, power))];
			const gutter = passes ? filled(lamp, LEFT) : undefined;
			if (shows <= 0 || each.line.length === 0) {
				rows.push(row(gutter ?? []));
				return;
			}
			const text = shone(tones, each.line, line, place, power, shows);
			const inked = gutter ? [...gutter, ...after(text, LEFT)] : text;
			const { task } = each;
			const isChosen = this.task === task && task !== undefined;
			rows.push(
				row(
					isChosen ? chosen(tones, inked, view.width) : inked,
					task === undefined
						? undefined
						: () => {
								this.task = task;
							},
				),
			);
		});
		return rows;
	}

	/** The first page of a session, before anything is said in it. */
	page(view: LandingView): Row[] {
		// The room keeps its size as the box grows, so nothing in it jumps; the box only takes its last lines away.
		this.#rows = this.#drawn(view, 0, 1).slice(0, Math.max(1, view.shown));
		return this.#rows;
	}

	/** What is left of the room under the first lines of a session, as the lamp leaves it for the box. */
	leaving(view: LandingView, from: number): Row[] {
		if (!this.#scene || view.motion.still) return [];
		const { now } = view.motion;
		this.#left ??= now;
		const left = 1 - (now - this.#left) / LEAVING;
		if (left <= 0) {
			this.#scene = undefined;
			return [];
		}
		view.motion.keep();
		return this.#drawn(view, from, left).slice(0, Math.max(0, view.shown - from));
	}
}

/** What is left of a line behind its first columns, all of them one cell wide. */
function after(line: Line, columns: number): Line {
	let left = columns;
	return line.flatMap((one) => {
		const letters = [...one.t];
		const kept = letters.slice(left).join("");
		left = Math.max(0, left - letters.length);
		return kept ? [{ ...one, t: kept }] : [];
	});
}

/** Words the lamp shines on as it comes by, as far as they are woken. */
function shone(tones: Tones, line: Line, at: number, lamp: Place, power: number, shows: number): Line {
	const joined = new Joined();
	let column = 0;
	for (const one of line) {
		const ink = one.fg ?? tones.text;
		for (const letter of one.t) {
			const spot = middle(column, at);
			// It lights the line it is on more than those above and below.
			const far = Math.hypot(lamp.x - spot.x, (lamp.y - spot.y) * 2);
			const falls = Math.round(Math.exp(-(far * far) / 110) * power * 8) / 8;
			const color: Color = mixed(mixed(tones.ground, ink, Math.round(shows * 12) / 12), tones.lamp, falls * 0.8);
			joined.add(letter, letter === " " ? undefined : color, { bold: one.bold, mark: one.mark });
			column += width([run(letter)]);
		}
	}
	return joined.line;
}

/** The task you went to lies in the light of the lamp beside it, as what you say does. */
function chosen(tones: Tones, line: Line, most: number): Line {
	const light = (share: number) => mixed(tones.ground, tones.lamp, share);
	const [lies = []] = inLight([[...cut(after(line, 1), most - 20), run("  ↵", tones.soft)]], light, 0.24, 0.1);
	return cut([mark(" "), ...lies], most, "");
}
