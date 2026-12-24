// Stage: order comes from surface. The page holds the conversation alone, what you said at the right and what the agent
// says at the left. The work happens on a raised panel above the message box, whose pages turn by themselves, and as
// each step is over it leaves a chip on the page, at its place, which opens it again.
import type { Color } from "@earendil-works/pi-tui";
import type { Form, Option, Question } from "./form.ts";
import {
	type Button,
	beside,
	blank,
	blocksOf,
	code,
	comingOut,
	cut,
	filled,
	fitting,
	type Line,
	type Piece,
	type Row,
	row,
	run,
	spread,
	width,
	words,
	wrapped,
} from "./ink.ts";
import { did, doing, fuel, HOME, type Look, MODELS, type View, WORDMARK } from "./look.ts";
import { breath } from "./motion.ts";
import { type Diff, type Entry, lasted, partsOf, type Step, type Thought, type Turn } from "./session.ts";
import { mixed } from "./tones.ts";

const MEASURE = 92;
/** The rows of a page on the stage, always as many, so nothing below or above it jumps. */
const PAGE = 6;
const LEAVES = ["Thinking", "Steps", "Changes", "Plan"] as const;
type Leaf = (typeof LEAVES)[number];

const across = (view: View): number => view.width - 2;

/** The upper or lower edge of a surface, half a line high. */
const edge = (wide: number, color: Color, upper: boolean): Line => [
	run((upper ? "▄" : "▀").repeat(Math.max(0, wide)), color),
];

/** How far in the words on a surface stand. */
const INSET = 3;
const on = (view: View, line: Line, bg: Color): Line => [run(" "), ...filled([run("  "), ...line], across(view), bg)];

const chip = (text: Line, bg: Color): Line => [
	run(" ", undefined, { bg }),
	...text.map((one) => ({ ...one, bg: one.bg ?? bg })),
	run(" ", undefined, { bg }),
];

const nameOf = (path: string): string => path.split("/").at(-1) ?? path;

function bubble(view: View, lines: Line[], bg: Color): Row[] {
	const wide = Math.max(...lines.map(width)) + 4;
	const shift = run(" ".repeat(Math.max(1, view.width - wide - 1)));
	return [
		row([shift, ...edge(wide, bg, true)]),
		...lines.map((line) => row([shift, ...filled([run("  "), ...line], wide, bg)])),
		row([shift, ...edge(wide, bg, false)]),
	];
}

function you(view: View, turn: Turn): Row[] {
	const { tones, motion } = view;
	const arrived = motion.settled(`you:${turn.id}`, turn.id, 420, true);
	const bg = mixed(mixed(tones.ground, tones.accent, 0.5), mixed(tones.ground, tones.accent, 0.24), arrived);
	const room = Math.min(MEASURE - 12, Math.floor(view.width * 0.72));
	return bubble(view, wrapped([run(turn.prompt, tones.text)], room), bg);
}

function prose(view: View, text: string, live: boolean): Row[] {
	const { tones } = view;
	const room = Math.min(MEASURE, view.width - 6);
	const rows: Row[] = [];
	const blocks = blocksOf(text);
	blocks.forEach((block, index) => {
		if (index > 0) rows.push(blank());
		const last = live && index === blocks.length - 1;
		let lines: Line[] = [];
		if (block.type === "text") lines = wrapped(words(block.text, tones.text, tones), room);
		if (block.type === "list")
			lines = block.items.flatMap((item) =>
				wrapped(words(item, tones.text, tones), room - 2).map((line, part) => [
					run(part === 0 ? "• " : "  ", tones.accent),
					...line,
				]),
			);
		if (last) lines = comingOut(lines, tones.line);
		if (block.type === "code") {
			const wide = Math.min(room, Math.max(24, ...block.lines.map((line) => width(code(line, tones)))) + 4);
			lines = [
				edge(wide, tones.raised, true),
				...block.lines.map((line) => filled([run("  "), ...code(line, tones)], wide, tones.raised)),
				edge(wide, tones.raised, false),
			];
		}
		if (block.type === "table") {
			const all = [block.head, ...block.rows];
			const wide = block.head.map((_, at) =>
				Math.max(...all.map((cells) => width(words(cells[at] ?? "", tones.text, tones)))),
			);
			lines = all.map((cells, at) => {
				const line = cells.flatMap((cell, each) => [
					run("  "),
					...filled(words(cell, at === 0 ? tones.soft : tones.text, tones), wide[each] ?? 0),
					run("  "),
				]);
				return filled(line, width(line), at === 0 ? tones.lifted : tones.raised);
			});
		}
		rows.push(...lines.map((line) => row([run("  "), ...line])));
	});
	return rows;
}

/** What a step leaves on the page. */
function receipt(view: View, each: Step | Thought): Line {
	const { tones, motion } = view;
	const fresh = motion.settled(`chip:${each.id}`, each.id, 600, true);
	const lit = (color: Color) => mixed(color, tones.raised, fresh);
	if (each.kind === "thought")
		return chip(
			[run("Thought ", tones.muted), run(lasted((each.end ?? 0) - each.start), tones.soft)],
			lit(tones.works),
		);
	const bg = each.failed ? mixed(tones.ground, tones.failed, 0.24) : lit(tones.done);
	if (each.added !== undefined)
		return chip(
			[
				run(`${nameOf(each.target)} `, tones.soft),
				run(`+${each.added}`, tones.done),
				...(each.removed ? [run(` −${each.removed}`, tones.failed)] : []),
			],
			bg,
		);
	const sign = each.failed ? [run("✗ ", tones.failed)] : each.tool === "run" ? [run("✓ ", tones.done)] : [];
	const name = each.tool === "run" ? each.target : `${did(each.tool)} ${nameOf(each.target)}`;
	return chip([...sign, run(name, tones.soft), run(`  ${each.figure ?? ""}`, tones.muted)], bg);
}

const leafOf = (each: Entry): Leaf =>
	each.kind === "thought" ? "Thinking" : each.kind === "step" && each.added !== undefined ? "Changes" : "Steps";

function chips(view: View, all: (Step | Thought)[]): Row[] {
	const lines: Button[][] = [[]];
	let used = 0;
	for (const each of all) {
		const leaf = leafOf(each);
		const next = { line: receipt(view, each), act: () => view.turnTo(view.leaf === leaf ? undefined : leaf) };
		const wide = width(next.line) + 1;
		if (used > 0 && used + wide > view.width - 4) {
			lines.push([]);
			used = 0;
		}
		lines.at(-1)?.push(next);
		used += wide;
	}
	// Chips are surfaces, so lines of them need a little ground between them.
	return lines.flatMap((buttons, index) => {
		const { line, act } = beside(buttons);
		return [...(index > 0 ? [blank()] : []), row([run("  "), ...line], (column) => act(column - 2))];
	});
}

function page(view: View): Row[] {
	const { session, tones } = view;
	if (session.turns.length === 0) return home(view);
	const rows: Row[] = [];
	for (const turn of session.turns) {
		rows.push(blank(), ...you(view, turn));
		let work: (Step | Thought)[] = [];
		const flush = () => {
			if (work.length > 0) rows.push(blank(), ...chips(view, work));
			work = [];
		};
		for (const each of turn.entries) {
			if (each.kind === "thought" || each.kind === "step") {
				if (each.end !== undefined) work.push(each);
				continue;
			}
			if (each.kind === "say") {
				flush();
				rows.push(blank(), ...prose(view, each.text.slice(0, each.shown), each.end === undefined));
			}
			if (each.kind === "ask" && each.answers) {
				flush();
				const lines = each.answers.flatMap((answer) => [
					[
						run(`${answer.name}  `, tones.muted),
						run([...answer.picked, ...(answer.own ? [`“${answer.own}”`] : [])].join(", ") || "nothing", tones.text),
					],
					...answer.notes.map((note) => [run(`“${note.says}”`, tones.soft)]),
				]);
				rows.push(blank(), ...bubble(view, lines, mixed(tones.ground, tones.asks, 0.2)));
			}
			if (each.kind === "end") {
				flush();
				const facts = `${each.stopped ? "Stopped after" : "Done in"} ${lasted(each.ms)}`;
				rows.push(blank(), row([run("  "), run(facts, tones.faint)]));
			}
		}
		flush();
	}
	rows.push(blank());
	return rows;
}

function home(view: View): Row[] {
	const { tones, motion } = view;
	const up = motion.glide("home", 1, 700, 0);
	const centered = (line: Line): Line => [
		run(" ".repeat(Math.max(0, Math.floor((view.width - width(line)) / 2)))),
		...line,
	];
	const rows: Row[] = Array.from({ length: Math.max(1, Math.floor(view.height * 0.12 * up)) }, blank);
	for (const line of WORDMARK)
		rows.push(
			row(
				centered(
					[...line].map((letter, index) =>
						run(letter, mixed(tones.ground, mixed(tones.accent, tones.link, index / 23), up)),
					),
				),
			),
		);
	rows.push(blank(), row(centered([run(`${HOME.project}  `, tones.soft), run(HOME.branch, tones.muted)])), blank());
	// The open tasks lie side by side, as far as there is room for them.
	const room = Math.min(view.width - 6, 102);
	const many = room >= 78 ? 3 : room >= 52 ? 2 : 1;
	const wide = Math.floor((room - (many - 1) * 2) / many);
	const cards = HOME.tasks.slice(0, many).map((task, index) => {
		const bg = index === 0 ? tones.lifted : tones.raised;
		const inner = wide - 4;
		const bar = Math.round((task.done / task.of) * inner * up);
		const goal = wrapped([run(task.goal, tones.muted)], inner);
		return [
			edge(wide, bg, true),
			filled([run("  "), run(task.name, tones.text, { bold: true })], wide, bg),
			filled([run("  "), ...(goal[0] ?? [])], wide, bg),
			filled([run("  "), ...(goal[1] ?? [])], wide, bg),
			filled([run("  "), run("━".repeat(bar), tones.accent), run("━".repeat(inner - bar), tones.line)], wide, bg),
			filled([run("  "), run(`${task.done} of ${task.of}`, tones.soft), run(`  ${task.when}`, tones.faint)], wide, bg),
			edge(wide, bg, false),
		];
	});
	for (let at = 0; at < 7; at++)
		rows.push(row(centered(cards.flatMap((card, index) => [...(index > 0 ? [run("  ")] : []), ...(card[at] ?? [])]))));
	rows.push(blank());
	for (const each of HOME.recent)
		rows.push(
			row(
				centered(
					filled([run(each.when.padEnd(6), tones.faint), run(each.did, tones.muted)], cards.length * (wide + 2) - 2),
				),
			),
		);
	return rows;
}

interface Tab extends Button {
	here: boolean;
}

/** Tabs with a line under the one you are on, which slides from one to the next. */
function tabs(view: View, names: Tab[], right: Button, ink: Color, bg: Color, slide: string): Row[] {
	const { tones, motion } = view;
	const room = across(view) - 4;
	const gap = [run("   ")];
	const at = names.findIndex((each) => each.here);
	const start = names.slice(0, at).reduce((sum, each) => sum + width(each.line) + width(gap), 0);
	const from = Math.round(motion.glide(`${slide}:from`, start, 220));
	const to = Math.round(motion.glide(`${slide}:to`, start + width(names[at]?.line ?? []), 220));
	const { line, act } = beside(names, gap);
	const end = room - width(right.line);
	const hair = mixed(bg, tones.text, 0.12);
	const rule = [
		run("─".repeat(from), hair),
		run("━".repeat(Math.max(0, to - from)), ink),
		run("─".repeat(Math.max(0, room - to)), hair),
	];
	return [
		row(on(view, spread(line, right.line, room), bg), (column) =>
			column - INSET >= end ? right.act?.() : act(column - INSET),
		),
		row(on(view, rule, bg)),
	];
}

function diffLine(view: View, line: Diff): Line {
	const { tones } = view;
	const [sign, ink] =
		line.kind === "+" ? ["+", tones.done] : line.kind === "-" ? ["−", tones.failed] : [" ", tones.faint];
	const tint = line.kind === "+" ? tones.done : line.kind === "-" ? tones.failed : undefined;
	const text =
		line.kind === "-" || line.kind === " "
			? [run(line.text.replace(/\t/g, "  "), line.kind === "-" ? tones.soft : tones.muted)]
			: code(line.text, tones);
	const all = [run(`${String(line.number ?? "").padStart(3)} `, tones.faint), run(`${sign} `, ink), ...text];
	return tint ? all.map((one) => ({ ...one, bg: mixed(tones.raised, tint, 0.16) })) : all;
}

/** What the agent thinks, as on a teleprompter: the sentence it is at is bright, and those before it move up. */
function thinking(view: View, turn: Turn, room: number): Line[] {
	const { tones } = view;
	const each = turn.entries.findLast((entry): entry is Thought => entry.kind === "thought");
	if (!each) return [[run("Nothing thought yet.", tones.muted)]];
	const live = each.end === undefined;
	const parts = partsOf(each.text.slice(0, each.shown));
	const said = parts.map((part) => part.text).join(" ");
	const start = Math.max(0, said.slice(0, -2).search(/[^.?!]*$/));
	const lines = wrapped(
		[
			...words(said.slice(0, start), tones.muted, tones, tones.soft),
			...words(said.slice(start), tones.text, tones, tones.text),
		],
		Math.min(room, MEASURE),
	);
	const crumbs: Line = parts
		.filter((part) => part.named)
		.flatMap((part, index, all) => [
			run(index > 0 ? "  ›  " : "", tones.faint),
			run(part.title, index === all.length - 1 ? tones.works : tones.muted),
		]);
	const head = crumbs.length > 0 ? [cut(crumbs, room)] : [];
	const shown = lines.slice(-(PAGE - head.length));
	return [...head, ...(live ? comingOut(shown, tones.line) : shown)];
}

function steps(view: View, turn: Turn, room: number): Line[] {
	const { tones, now, session } = view;
	const all = turn.entries.filter((entry): entry is Step => entry.kind === "step");
	if (all.length === 0) return [[run("No steps yet.", tones.muted)]];
	const live = all.findLast((step) => step.end === undefined);
	const at = live ?? all.findLast((step) => step.failed || step.tool === "run") ?? all.at(-1);
	const half = room >= 84 ? Math.floor(room * 0.46) : room;
	const list = all.slice(-PAGE).map((step) => {
		const goes = step.end === undefined;
		const mark = goes
			? run("● ", mixed(tones.raised, tones.works, 0.3 + 0.7 * breath(now, 1400)))
			: run(step.failed ? "✗ " : "✓ ", step.failed ? tones.failed : tones.done);
		const verb = step.tool === "run" ? "" : `${goes ? doing(step.tool) : did(step.tool)} `;
		const took = lasted((step.end ?? session.time) - step.start);
		return spread(
			[mark, run(verb, tones.muted), run(step.target, goes ? tones.text : tones.soft)],
			[run(took, goes ? tones.works : tones.faint)],
			half - 2,
		);
	});
	if (half === room) return list;
	const said = (at?.output ?? []).slice(0, at?.end === undefined ? at?.shown : undefined).filter((line) => line.trim());
	const output = said.length > 0 ? said.slice(-PAGE) : (at?.content?.slice(0, PAGE) ?? []);
	return Array.from({ length: PAGE }, (_, index) => {
		const line = output[index];
		const ink = /error/.test(line ?? "") ? tones.failed : tones.soft;
		const text: Line =
			line === undefined
				? []
				: at?.content && said.length === 0
					? code(line, tones, tones.soft)
					: line.startsWith("✓")
						? [run("✓", tones.done), run(line.slice(1), tones.soft)]
						: [run(line.replace(/\t/g, " "), ink)];
		return [
			...filled(list[index] ?? [], half - 1),
			run("▏ ", mixed(tones.raised, tones.text, 0.2)),
			...cut(text, room - half - 2),
		];
	});
}

function changes(view: View, turn: Turn, room: number): Line[] {
	const { tones } = view;
	const all = turn.entries.filter((entry): entry is Step => entry.kind === "step" && entry.added !== undefined);
	const last = all.at(-1);
	if (!last) return [[run("Nothing changed yet.", tones.muted)]];
	const names = all.flatMap(
		(step): Line => [
			...chip(
				[run(nameOf(step.target), step === last ? tones.text : tones.muted)],
				step === last ? tones.lifted : tones.raised,
			),
			run(" "),
		],
	);
	const diff = last.diff ?? (last.content ?? []).map((text, index): Diff => ({ kind: "+", number: index + 1, text }));
	const from = Math.max(0, diff.findIndex((line) => line.kind !== " ") - 1);
	return [cut(names, room), ...diff.slice(from, from + PAGE - 1).map((line) => cut(diffLine(view, line), room))];
}

function plan(view: View): Line[] {
	const { tones, session, now } = view;
	const { plan } = session;
	if (!plan) return [[run("No plan.", tones.muted)]];
	return plan.steps.map((step, index) => {
		const [mark, ink] =
			index < plan.done
				? [run("✓ ", tones.done), tones.muted]
				: index === plan.done && session.working
					? [run("● ", mixed(tones.raised, tones.works, 0.3 + 0.7 * breath(now))), tones.text]
					: [run("○ ", tones.faint), tones.soft];
		return [mark, run(step, ink)];
	});
}

/** The page the stage turns to by itself. */
function playing(view: View): Leaf {
	const live = view.session.live;
	const at = live ?? view.session.turn?.entries.findLast((entry) => entry.kind === "thought" || entry.kind === "step");
	if (at?.kind === "thought") return "Thinking";
	if (at?.kind === "step" && (at.tool === "edit" || at.tool === "write")) return "Changes";
	return "Steps";
}

function panel(view: View): Row[] {
	const { tones, session, motion } = view;
	const turn = session.turn;
	const open = turn !== undefined && (session.working || view.leaf !== undefined);
	const tall = Math.round(motion.glide("stage", open ? PAGE + 4 : 0, 240, 0));
	if (!turn || tall === 0) return [];
	const bg = tones.raised;
	const leaf = (view.leaf as Leaf | undefined) ?? playing(view);
	const room = across(view) - 4;
	const count = { Thinking: 0, Steps: 0, Changes: 0, Plan: 0 };
	for (const each of turn.entries) {
		if (each.kind !== "step") continue;
		count.Steps++;
		if (each.added !== undefined) count.Changes++;
	}
	const facts = (each: Leaf) =>
		each === "Plan" && session.plan
			? ` ${session.plan.done}/${session.plan.steps.length}`
			: count[each]
				? ` ${count[each]}`
				: "";
	const names = LEAVES.map((each) => ({
		line: [run(each, each === leaf ? tones.text : tones.muted, { bold: each === leaf }), run(facts(each), tones.faint)],
		here: each === leaf,
		act: () => view.turnTo(each),
	}));
	const since = lasted(session.time - turn.start);
	const right: Button = {
		line: [
			run(session.working ? `${since}  ` : "", tones.soft),
			run("esc", tones.soft),
			run(session.working ? " stop" : " close", tones.muted),
		],
		act: () => view.press("\x1b"),
	};
	const lines =
		leaf === "Thinking"
			? thinking(view, turn, room)
			: leaf === "Steps"
				? steps(view, turn, room)
				: leaf === "Changes"
					? changes(view, turn, room)
					: plan(view);
	const turned = motion.settled("leaf", leaf, 180);
	const inner = Array.from({ length: PAGE }, (_, index) =>
		(lines[index] ?? []).map((one) => ({ ...one, fg: one.fg ? mixed(bg, one.fg, 0.25 + 0.75 * turned) : one.fg })),
	);
	const rows: Row[] = [
		row([run(" "), ...edge(across(view), bg, true)]),
		...tabs(view, names, right, tones.works, bg, "tabs"),
		...inner.map((each) => row(on(view, each, bg))),
		row(on(view, [], bg)),
	];
	return rows.slice(0, tall);
}

interface Key {
	key?: string;
	does: string;
	act: () => void;
}

/** A button that says its key, filled in a color where Enter presses it. */
function button(view: View, { key = "", does, act }: Key, ink?: Color, rest = view.tones.lifted): Button {
	const { tones } = view;
	const [word, sign] = ink ? [tones.ground, tones.ground] : [tones.soft, tones.muted];
	const name = run(does, word, { bold: ink !== undefined });
	// A digit picks what follows it; any other key comes after what it does.
	const line = /^\d$/.test(key) ? [run(`${key} `, sign), name] : [name, run(key ? ` ${key}` : "", sign)];
	return { line: chip(line, ink ?? rest), act };
}

function form(view: View): Row[] {
	const { tones, session, motion } = view;
	const asked = session.form;
	if (!asked) return [];
	const bg = tones.raised;
	const room = across(view) - 4;
	const several = asked.questions.length > 1;
	const heads = [
		...asked.questions.map((question, at) => ({ name: question.name, done: asked.isAnswered(at) })),
		...(several ? [{ name: "Send", done: false }] : []),
	];
	const names = heads.map(({ name, done }, at) => {
		const here = at === asked.at;
		return {
			line: [run(name, here ? tones.asks : tones.muted, { bold: here }), run(done && !here ? " ✓" : "", tones.done)],
			here,
			act: () => asked.goTo(at),
		};
	});
	const rows: Row[] = [
		row([run(" "), ...edge(across(view), bg, true)]),
		...tabs(view, names, { line: [run("Castro asks", tones.asks)] }, tones.asks, bg, "asked"),
	];
	const put = (line: Line = [], act?: (column: number) => void) =>
		rows.push(row(on(view, line, bg), act && ((column) => act(column - INSET))));
	const buttons: Button[] = [];
	const { question } = asked;
	if (question) {
		for (const line of wrapped([run(question.asks, tones.text, { bold: true })], room)) put(line);
		put();
		const last = question.options.length;
		if (question.edit) {
			for (const line of question.edit.diff) put(cut(diffLine(view, line), room));
			put();
			[...question.options.map((option) => option.label), question.own ?? "Something else…"].forEach((does, index) => {
				const key = { key: String(index + 1), does, act: () => view.take(index) };
				buttons.push(button(view, key, asked.row === index ? tones.asks : undefined));
			});
			if (asked.writing) {
				put([run("› ", tones.asks), ...view.typed(room - 4)]);
				put();
			}
		} else {
			if (asked.sideways) cards(view, question, put);
			else stack(view, question, put);
			put();
			const here = asked.row === last;
			const own = asked.own[asked.at];
			const well = mixed(tones.raised, tones.dark ? tones.ground : tones.text, tones.dark ? 0.75 : 0.06);
			const says = own ? `“${own}”` : (question.own ?? "Or say it in your own words…");
			const typed = asked.writing?.what === "own" ? view.typed(room - 6) : [run(says, here ? tones.text : tones.muted)];
			const number = run(` ${last + 1}  `, here ? tones.asks : tones.muted);
			put(filled([number, ...typed], room, well), () => view.take(last));
			put();
			const pick = question.several ? "Go on" : "Pick";
			buttons.push(button(view, { key: "↵", does: pick, act: () => view.press("\r") }, tones.asks));
			if (question.several) buttons.push(button(view, { key: "space", does: "Tick", act: () => view.press(" ") }));
			buttons.push(
				button(view, { key: "⇥", does: "Add a note", act: () => view.press("\t") }),
				button(view, { key: "esc", does: asked.at > 0 ? "Back" : "Stop", act: () => view.press("\x1b") }),
			);
		}
	} else {
		put([run("Send these answers?", tones.text, { bold: true })]);
		put();
		for (const answer of asked.answers()) {
			const says = [...answer.picked, ...(answer.own ? [`“${answer.own}”`] : [])].join(", ") || "nothing";
			put([run(answer.name.padEnd(12), tones.muted), run(says, tones.text)]);
			for (const note of answer.notes) put([run(" ".repeat(12)), run(`“${note.says}”`, tones.soft)]);
		}
		put();
		["Send", "Change an answer"].forEach((does, index) => {
			const key = { key: String(index + 1), does, act: () => view.take(index) };
			buttons.push(button(view, key, asked.row === index ? tones.asks : undefined));
		});
	}
	const { line, act } = beside(buttons);
	put(line, act);
	rows.push(row([run(" "), ...edge(across(view), bg, false)]));
	const tall = Math.max(4, Math.round(motion.glide("form", rows.length, 220, PAGE + 4)));
	return rows.length > tall ? [...rows.slice(0, tall - 1), rows.at(-1) as Row] : rows;
}

/** What an answer looks like, wherever it stands: its title, what it is about, and the note on it. */
function answerOf(view: View, question: Question, index: number, room: number) {
	const { tones, session, motion } = view;
	const asked = session.form as Form;
	const option = question.options[index] as Option;
	const here = asked.row === index;
	const lit = motion.glide(`card:${asked.at}:${index}`, here ? 1 : 0, 160);
	const picked = asked.picked[asked.at]?.has(index) === true;
	const note = asked.note(index);
	const writing = asked.writing?.what === "note" && here;
	return {
		here,
		lit,
		face: mixed(mixed(tones.raised, tones.text, 0.06), mixed(tones.raised, tones.asks, tones.dark ? 0.15 : 0.2), lit),
		title: [
			run(`${index + 1}  `, here ? tones.asks : tones.muted),
			...(question.several ? [run(picked ? "● " : "○ ", picked ? tones.done : tones.faint)] : []),
			run(option.label, here ? tones.text : tones.soft, { bold: here }),
		],
		about: wrapped([run(option.about, here ? tones.text : tones.muted)], room),
		note: writing
			? [run("“", tones.accent), ...view.typed(room - 2)]
			: note
				? [run(`“${note}”`, tones.accent)]
				: undefined,
		advised: option.recommended ? [run("recommended", here ? tones.soft : tones.faint)] : [],
	};
}

type Put = (line?: Line, act?: (column: number) => void) => void;

/** Answers side by side. */
function cards(view: View, question: Question, put: Put): void {
	const { tones } = view;
	const count = question.options.length;
	const gap = 2;
	const wide = Math.floor((across(view) - 4 - (count - 1) * gap) / count);
	const all = question.options.map((_, index) => answerOf(view, question, index, wide - 4));
	const tallest = Math.max(...all.map((each) => each.about.length));
	const press = (column: number) => {
		const index = Math.floor(column / (wide + gap));
		if (index >= 0 && index < count) view.take(index);
	};
	const line = (draw: (each: (typeof all)[number]) => Line) =>
		put(
			all.flatMap((each, index) => [...(index > 0 ? [run(" ".repeat(gap))] : []), ...draw(each)]),
			press,
		);
	const inside = (each: (typeof all)[number], text: Line) => filled([run("  "), ...text], wide, each.face);
	line((each) => [run("▄".repeat(wide), mixed(each.face, tones.asks, each.lit))]);
	line((each) => inside(each, each.title));
	for (let at = 0; at < tallest; at++) line((each) => inside(each, each.about[at] ?? []));
	line((each) => inside(each, each.note ?? each.advised));
	line((each) => [run("▀".repeat(wide), each.face)]);
}

/** Answers one below the other, where there is no room beside. */
function stack(view: View, question: Question, put: Put): void {
	const { tones } = view;
	const room = across(view) - 4;
	question.options.forEach((_, index) => {
		const { face, lit, title, about, note, advised } = answerOf(view, question, index, room - 7);
		const inside = (text: Line) => {
			const bar = run("▌ ", mixed(face, tones.asks, lit), { bg: face });
			put([bar, ...filled(text, room - 2, face)], () => view.take(index));
		};
		inside(spread(title, [...advised, run(" ")], room - 2));
		for (const line of about) inside([run("   "), ...line]);
		if (note) inside([run("   "), ...note]);
	});
}

function composer(view: View, stands: boolean): Row[] {
	const { tones, session } = view;
	const bg = tones.lifted;
	const room = across(view) - 4;
	const rows: Row[] = [];
	const { menu, picker } = view;
	const under = stands ? tones.raised : undefined;
	rows.push(row([run(" "), run("▄".repeat(across(view)), bg, under ? { bg: under } : {})]));
	const put = (line: Line = [], act?: (column: number) => void, face = bg) =>
		rows.push(row(on(view, line, face), act && ((column) => act(column - INSET))));
	const listed = mixed(bg, tones.accent, 0.24);
	const chipped = mixed(bg, tones.text, 0.1);
	if (picker) {
		put([run("Model", tones.text, { bold: true })]);
		put();
		picker.items.forEach((model, index) => {
			const here = index === picker.at;
			const bar = Math.round(model.used * 10);
			put(
				spread(
					[
						run(model.name.padEnd(20), here ? tones.text : tones.soft, { bold: here }),
						run(model.account.padEnd(11), here ? tones.soft : tones.muted),
						run(model.note ?? "", here ? tones.soft : tones.muted),
					],
					[
						run("━".repeat(bar), fuel(tones, model.used)),
						run("━".repeat(10 - bar), mixed(bg, tones.text, 0.2)),
						run(`${String(Math.round(model.used * 100)).padStart(4)}%`, fuel(tones, model.used)),
						run(model.resets.padStart(11), tones.muted),
					],
					room,
				),
				() => view.choose(index),
				here ? listed : bg,
			);
		});
		put();
		const { line, act } = beside([
			button(view, { key: "↵", does: "Take it", act: () => view.press("\r") }, tones.accent),
			button(view, { key: "esc", does: "Leave it", act: () => view.press("\x1b") }, undefined, chipped),
		]);
		put(line, act);
	} else {
		if (menu) {
			menu.items.forEach((command, index) => {
				const here = index === menu.at;
				put(
					[
						run(`/${command.name}`.padEnd(12), here ? tones.text : tones.soft, { bold: here }),
						run(command.does, tones.muted),
					],
					undefined,
					here ? listed : bg,
				);
			});
			put();
		}
		if (view.hint !== undefined)
			put([run(view.hint.slice(0, 1), tones.ground, { bg: tones.soft }), run(view.hint.slice(1), tones.muted)]);
		else for (const line of view.input(room)) put(line);
		put();
		const chosen = MODELS[view.model];
		const send = { key: "↵", does: session.working ? "Steer" : "Send", act: () => view.press("\r") };
		const fact = (text: string, rank: number, ink = tones.muted) => ({
			line: [...chip([run(text, ink)], chipped), run(" ")],
			rank,
			act: view.pick,
		});
		const [left, right] = fitting<Piece & Button>(
			[
				{ line: [run(HOME.project, tones.soft)], rank: 0 },
				{ line: [run(`  ${HOME.branch}`, tones.muted)], rank: 2 },
				{ line: [run("   5h 26%  week 14%", tones.muted)], rank: 6 },
			],
			[
				fact(chosen?.name ?? "", 1, tones.soft),
				fact(chosen?.account ?? "", 4),
				fact("high", 5),
				fact(`${Math.round(session.context * 100)}% full`, 3),
				{ ...button(view, send, session.working ? tones.works : tones.accent), rank: 0 },
			],
			room,
		);
		const { line, act } = beside(right, []);
		const start = room - width(line);
		put(
			spread(
				left.flatMap((each) => each.line),
				line,
				room,
				0,
			),
			(column) => act(column - start),
		);
	}
	rows.push(row([run(" "), ...edge(across(view), bg, false)]));
	return rows;
}

function dock(view: View): Row[] {
	const { tones, session, motion, now } = view;
	const rows: Row[] = [];
	for (const text of view.queued) {
		const line = chip(
			[run("next  ", tones.muted), run(cut([run(text)], view.width - 20)[0]?.t ?? "", tones.soft)],
			tones.raised,
		);
		rows.push(row([run(" ".repeat(Math.max(1, view.width - width(line) - 1))), ...line]));
	}
	const { toast } = session;
	if (toast) {
		if (now - toast.at > 9000) session.toast = undefined;
		else {
			const face = mixed(tones.ground, tones.asks, 0.28);
			const line = chip(
				[run("● ", tones.asks), run(`${toast.from}  `, tones.text, { bold: true }), run(toast.text, tones.text)],
				face,
			);
			// It slides in from the right.
			const shift = Math.round(motion.glide(`toast:${toast.at}`, 1, 320, 0) * (width(line) + 1));
			const left = Math.max(1, view.width - shift);
			rows.push(row([run(" ".repeat(left)), ...cut(line, view.width - left, "")]), blank());
		}
	}
	if (session.form) return [...rows, ...form(view)];
	motion.forget("form");
	const stands = panel(view);
	return [...rows, ...stands, ...composer(view, stands.length > 0)];
}

function sheet(view: View): Row[] {
	const { tones, now } = view;
	const rows: Row[] = [blank()];
	const room = Math.min(MEASURE, view.width - 6);
	const say = (text: string, ink = tones.soft) => {
		for (const line of wrapped(words(text, ink, tones), room)) rows.push(row([run("  "), ...line]));
	};
	const card = (title: string, lines: string[], face = tones.raised) => {
		const wide = Math.min(room + 4, view.width - 4);
		rows.push(row([run("  "), ...edge(wide, face, true)]));
		rows.push(row([run("  "), ...filled([run("  "), run(title, tones.text, { bold: true })], wide, face)]));
		for (const text of lines)
			for (const line of wrapped(words(text, tones.soft, tones), wide - 4))
				rows.push(row([run("  "), ...filled([run("  "), ...line], wide, face)]));
		rows.push(row([run("  "), ...edge(wide, face, false)]));
	};
	rows.push(row([run("  "), run("Stage", tones.text, { bold: true })]));
	say(
		"Order comes from surface. The page holds the conversation alone; the work happens on a raised panel, and leaves a chip where it happened.",
	);
	rows.push(blank());
	card("What it holds to", [
		"The page is for people: your words at the right, the agent's at the left, and nothing scrolls by while it works.",
		"The higher a surface, the nearer it is to your hands. Ground is read, the raised panel is watched, the box is written into.",
		"What can be pressed looks like it: chips open what they name, and buttons say their key.",
		"The panel is always as tall, so nothing jumps while it plays.",
	]);
	card("The panel turns its own pages", [
		"Thinking is a teleprompter: the sentence the agent is at is bright, those before it move up, and titles become a trail of crumbs.",
		"Steps shows the list and the live output beside it; Changes the files and the last edit; Plan what is left.",
		"⌃T and ⌃O turn to a page and keep it, also after the turn, and esc lets go.",
	]);
	card(
		"Questions are cards",
		[
			"Answers lie side by side with ← and → between them, a field for your own words below, and buttons that say what comes next. In a narrow pane they stack.",
			"Your answers go on the page as your own words.",
		],
		mixed(tones.ground, tones.asks, 0.2),
	);
	const live = mixed(tones.raised, tones.works, 0.3 + 0.7 * breath(now));
	rows.push(
		blank(),
		row([
			run("  "),
			...chip([run("● ", live), run("at work", tones.text)], tones.raised),
			run(" "),
			...chip([run("limit.ts ", tones.soft), run("+4", tones.done), run(" −2", tones.failed)], tones.raised),
			run(" "),
			...chip([run("✗ npm run build", tones.soft)], mixed(tones.ground, tones.failed, 0.24)),
			run(" "),
			...button(view, { key: "↵", does: "Pick", act: () => {} }, tones.asks).line,
			run(" "),
			...button(view, { key: "esc", does: "Stop", act: () => {} }).line,
		]),
		blank(),
	);
	card("Motion", [
		"The panel slides open in 0.24 s, the line under a tab slides to the next in 0.22 s, pages fade into each other in 0.18 s, and chips flash as they land.",
	]);
	card("What it costs", [
		"What a step did is a key away rather than on the page. Fills are one color, and Casterm's panes are not, so surfaces show their edges there. Casterm cannot read answers that lie side by side, so it would have to be told them.",
	]);
	rows.push(blank());
	return rows;
}

export const stage: Look = {
	name: "Stage",
	idea: "order by surface",
	page,
	dock,
	sheet,
	sideways: (view) => {
		const asked = view.session.form;
		if (!asked) return false;
		if (asked.reviewing || asked.question?.edit) return true;
		return across(view) - 4 >= 78 && (asked.question?.options.length ?? 9) <= 3;
	},
	turn: (view, to) => {
		if (to === "thoughts") return view.turnTo(view.leaf === "Thinking" ? undefined : "Thinking");
		const order: (string | undefined)[] = ["Steps", "Changes", "Plan", undefined];
		view.turnTo(order[(order.indexOf(view.leaf) + 1) % order.length]);
	},
};
