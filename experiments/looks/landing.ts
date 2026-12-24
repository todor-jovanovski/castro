// The landing of Lamplight: a dark room with one lamp in it. The lamp comes up out of the message box, wakes what is
// written on its way, goes along under the word Castro and is at home in its O. From there it goes where you look: to
// the pointer, to a task you go to, and down into the box as soon as you write.
import type { Color } from "@earendil-works/pi-tui";
import { cut, filled, inLight, Joined, type Line, type Row, row, run, width } from "./ink.ts";
import { Lamp, Light, lampColor, lit, middle, type Place, type Word, wayThrough, wordFor } from "./lamp.ts";
import { HOME, type View } from "./look.ts";
import { breath } from "./motion.ts";
import { mixed } from "./tones.ts";

/** Where words begin, after the gutter. */
const LEFT = 3;
/** The lines of the screen that are not the page's as long as the box has one line: the bar, the box and the foot. */
const AROUND = 5;
/** How long the lamp is on its way at first, and how long the room stays as it leaves. */
const OPENING = 1900;
const LEAVING = 600;
/** How long the lamp stays with the pointer once that rests. */
const POINTING = 2500;
/** How long it breathes after the last thing you did. */
const AWAKE = 30_000;
/** What shows of a letter that no light falls on, at its head and at its foot. */
const SHADE = [0.24, 0.17] as const;
const LETTERS = { reach: 31, density: 0.18 };
const DOTS = { reach: 27, density: 0.3, most: 0.66 };

interface Written {
	line: Line;
	task?: number;
}

/** What the room has under the word, as much of it as there is room for. */
function written(view: View, room: number): Written[] {
	const { tones } = view;
	const hour = new Date().getHours();
	const time = hour < 5 ? "Still up" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
	const under = (line: Line): Line => [run(" ".repeat(LEFT)), ...line];
	const greeting: Written[] = [
		{
			line: under([
				run(`${time}${view.you ? `, ${view.you}` : ""}.`, tones.text, { bold: true }),
				run("  Where do we go on?", tones.muted),
			]),
		},
		{ line: [] },
	];
	const tasks = HOME.tasks.map((task, index): Written => {
		const here = view.task === index;
		const ready = "▪".repeat(task.done) + "▫".repeat(task.of - task.done);
		return {
			task: index,
			line: [
				run(" "),
				run(here ? "◆" : "◇", here ? lampColor(tones) : tones.faint),
				run(" "),
				run(task.name.padEnd(16), here ? tones.text : tones.soft, { bold: here }),
				run(ready.padEnd(8), tones.muted),
				run(task.goal, here ? tones.soft : tones.muted),
				run(`  ${task.when}`, tones.faint),
			],
		};
	});
	const lately = HOME.recent.map(
		(each): Written => ({ line: under([run(each.when.padEnd(6), tones.faint), run(each.did, tones.faint)]) }),
	);
	const end: Written = { line: [] };
	const all = [...greeting, ...tasks, end, ...lately, end];
	if (all.length + 9 <= room) return all;
	const fewer = [...greeting, ...tasks, end];
	return fewer.length + 4 <= room ? fewer : [...tasks, end];
}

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

function roomOf(view: View): Room {
	const lines = Math.max(6, view.height - AROUND);
	const texts = written(view, lines);
	const above = Math.max(0, lines - texts.length);
	const word = wordFor(view.width - LEFT - 1, above - 2);
	const spare = above - (word?.art.length ?? 0);
	const top = Math.max(Math.floor(spare * 0.45), spare - 14);
	const box = { x: 2.5, y: lines * 2 + 1 };
	const home = word ? { x: LEFT + word.home.x, y: top * 2 + word.home.y } : box;
	return { lines, above, word, top, written: texts, home, box };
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
	const under = (top + word.art.length) * 2;
	return wayThrough([
		box,
		{ x: 1.5, y: above * 2 + 2 },
		{ x: LEFT + 3, y: under + 4 },
		{ x: LEFT + word.width * 0.42, y: under + 2.5 },
		{ x: LEFT + word.width * 0.8, y: under + 2.5 },
		home,
	]);
}

/** Where the lamp should be now. */
function wanted(view: View, room: Room, isLeaving: boolean): Place {
	if (isLeaving || view.writing) return room.box;
	if (view.task !== undefined) {
		const line = room.written.findIndex((each) => each.task === view.task);
		if (line >= 0) return middle(1, room.above + line);
	}
	const { pointer } = view;
	if (pointer && view.now - pointer.at < POINTING) {
		if (pointer.line < room.above) return middle(pointer.column, pointer.line);
		if (room.written[pointer.line - room.above]?.task !== undefined) return middle(1, pointer.line);
	}
	return room.home;
}

function moved(view: View, room: Room, isLeaving: boolean): Scene {
	const { motion, now } = view;
	const scene = motion.hold(
		"landing",
		(): Scene => ({
			lamp: new Lamp(motion.still ? room.home : room.box, now),
			born: now,
			isOpening: !motion.still,
			home: motion.still ? 0 : now,
			columns: new Map(),
			lines: new Map(),
		}),
	);
	const { lamp } = scene;
	const goal = wanted(view, room, isLeaving);
	const since = now - scene.born;
	if (motion.still) {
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
	if (scene.isOpening || lamp.isMoving(goal)) motion.keep(50);
	return scene;
}

/** How much of the lamp is in the message box, from 0 to 1. */
export function lampInBox(view: View): number {
	if (view.session.turns.length > 0 || view.motion.still) return view.session.turns.length > 0 || view.writing ? 1 : 0;
	const room = roomOf(view);
	const { place } = moved(view, room, false).lamp;
	const far = Math.hypot(place.x - room.box.x, place.y - room.box.y);
	return Math.exp(-(far * far) / 30);
}

/** The room's lines from one on, `left` being how much is left of it as the lamp leaves. */
function drawn(view: View, from: number, left: number): Row[] {
	const { tones, now, motion } = view;
	const room = roomOf(view);
	const scene = moved(view, room, left < 1);
	const { place } = scene.lamp;
	const { word, top, above } = room;
	const ink = lit(tones);
	const isHome = Math.hypot(place.x - room.home.x, place.y - room.home.y) < 1.4;
	const quiet = now - Math.max(scene.home, view.pointer?.at ?? 0);
	const breathes = isHome && !motion.still && quiet < AWAKE;
	if (breathes) motion.breathe();
	// As the lamp comes home, the O flares up, and then it breathes.
	const flare = isHome && !scene.isOpening ? 0.4 * Math.exp(-(now - scene.home) / 280) : 0;
	const power = Math.min(1, (now - scene.born) / 260 + (motion.still ? 1 : 0)) * left;
	const breathing = breathes ? 0.95 + 0.05 * breath(quiet, 3600) : 1;
	const woken = (at: number | undefined, ms: number) =>
		motion.still ? 1 : at === undefined ? 0 : Math.min(1, (now - at) / ms);

	const rows: Row[] = [];
	const reach = DOTS.reach + Math.max(0, view.width - 110) / 8;
	const light = word ? new Light(place, word, { x: LEFT, y: top * 2 }) : undefined;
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
				joined.add(glyph, ink(shade + (1 - rest) * falls + burns));
				continue;
			}
			// At home the lamp is the O, whose ring burns, and there is nothing in it.
			if (!isHome && column === lampAt.column && line === lampAt.line) {
				joined.add("◆", mixed(tones.ground, lampColor(tones), power));
				continue;
			}
			const inRing = word !== undefined && glyph !== undefined && column - LEFT >= word.ring;
			const falls =
				light && !inRing && (column - LEFT) % 2 === 0 ? DOTS.most * light.at(spot, reach, DOTS.density) * power : 0;
			if (falls < 0.05) joined.add(" ");
			else joined.add("·", ink(falls));
		}
		rows.push(row(joined.line));
	}
	room.written.forEach((each, index) => {
		const line = above + index;
		if (line < from) return;
		const shows = woken(scene.lines.get(line), 500) * Math.max(0, 1 - (1 - left) * 2.4);
		// On its way through the gutter the lamp goes in front of the marks.
		const passes = lampAt.line === line && lampAt.column < LEFT;
		const lamp = [run(" ".repeat(Math.max(0, lampAt.column))), run("◆", mixed(tones.ground, lampColor(tones), power))];
		const gutter = passes ? filled(lamp, LEFT) : undefined;
		if (shows <= 0 || each.line.length === 0) {
			rows.push(row(gutter ?? []));
			return;
		}
		const text = shone(view, each.line, line, place, power, shows);
		const inked = gutter ? [...gutter, ...after(text, LEFT)] : text;
		const { task } = each;
		rows.push(
			row(
				view.task === task && task !== undefined ? chosen(view, inked) : inked,
				task === undefined ? undefined : () => view.goToTask(task),
			),
		);
	});
	return rows;
}

/** What is left of a line behind its first columns, all of them one cell wide. */
function after(line: Line, columns: number): Line {
	let left = columns;
	return line.flatMap((one) => {
		const kept = [...one.t].slice(left).join("");
		left = Math.max(0, left - [...one.t].length);
		return kept ? [{ ...one, t: kept }] : [];
	});
}

/** Words the lamp shines on as it comes by, as far as they are woken. */
function shone(view: View, line: Line, at: number, lamp: Place, power: number, shows: number): Line {
	const { tones } = view;
	const bright = lampColor(tones);
	const joined = new Joined();
	let column = 0;
	for (const one of line) {
		const ink = one.fg ?? tones.text;
		for (const letter of one.t) {
			const spot = middle(column, at);
			// It lights the line it is on more than those above and below.
			const far = Math.hypot(lamp.x - spot.x, (lamp.y - spot.y) * 2);
			const falls = Math.round(Math.exp(-(far * far) / 110) * power * 8) / 8;
			const color: Color = mixed(mixed(tones.ground, ink, Math.round(shows * 12) / 12), bright, falls * 0.8);
			joined.add(letter, letter === " " ? undefined : color, { bold: one.bold });
			column += width([run(letter)]);
		}
	}
	return joined.line;
}

/** The task you went to lies in the light of the lamp beside it, as what you say does. */
function chosen(view: View, line: Line): Line {
	const { tones } = view;
	const light = (share: number) => mixed(tones.ground, lampColor(tones), share);
	const [lies = []] = inLight([[...after(line, 1), run("  ↵", tones.soft)]], light, 0.24, 0.1);
	return cut([run(" "), ...lies], view.width, "");
}

/** The first page of a session, before anything is said in it. */
export function landing(view: View): Row[] {
	// The room keeps its size as the box grows, so nothing in it jumps; the box only takes its last lines away.
	return drawn(view, 0, 1).slice(0, Math.max(1, view.room || view.height - AROUND));
}

/** What is left of the room under the first lines of a session, as the lamp leaves it for the box. */
export function leaving(view: View, from: number): Row[] {
	const turn = view.session.turns[0];
	if (!turn || view.motion.still || view.session.turns.length > 1) return [];
	const left = 1 - view.motion.age("landing:left", turn.id) / LEAVING;
	if (left <= 0) return [];
	view.motion.keep(50);
	return drawn(view, from, left).slice(0, Math.max(0, view.room - from));
}
