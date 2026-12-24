// Lamplight: there is one light, and it is where you should look. Everything stands in one column with a mark in the
// gutter before it, and what belongs to a mark hangs on a thread of its light. What you say is lit, what waits for you
// burns amber, and what is over goes dark but stays where it was.
import type { Color } from "@earendil-works/pi-tui";
import {
	between,
	blank,
	blocksOf,
	code,
	comingOut,
	cut,
	filled,
	inLight,
	type Line,
	type Row,
	ramp,
	row,
	run,
	shimmering,
	spread,
	width,
	words,
	wrapped,
} from "./ink.ts";
import { lampColor } from "./lamp.ts";
import { lampInBox, landing, leaving } from "./landing.ts";
import { activity, did, doing, fuel, HOME, type Look, MODELS, many, type View } from "./look.ts";
import { breath } from "./motion.ts";
import { type Diff, type Entry, lasted, partsOf, type Step, type Thought, type Turn } from "./session.ts";
import { mixed } from "./tones.ts";

/** The widest a line of prose gets, so the eye finds the next one. */
const MEASURE = 96;
/** How many lines of a thought are lit while it is thought. */
const LANTERN = 3;
const DIFF_LINES = 12;

const marked = (mark: Line, line: Line): Line => [run(" "), ...mark, run(" "), ...line];
const under = (line: Line, more = 0): Line => [run(" ".repeat(3 + more)), ...line];
const measure = (view: View): number => Math.max(20, Math.min(view.width - 5, MEASURE));

/** A mark that flashes in a color as something ends, and goes dark. */
function goneDark(view: View, name: string, value: unknown, flash: Color, rest: Color, ms = 900): Color {
	return ramp(flash, rest)(view.motion.settled(name, value, ms));
}

/** What you say lies in a light of its own, which falls from the bar before it. */
function you(view: View, turn: Turn): Row[] {
	const { tones, motion } = view;
	const arrived = motion.settled(`you:${turn.id}`, turn.id, 900, true);
	const bar = ramp(tones.text, tones.accent)(arrived);
	const light = (share: number) => mixed(tones.ground, tones.accent, share * (1 + 1.2 * (1 - arrived)));
	const lines = wrapped([run(turn.prompt, tones.text)], measure(view));
	const barred = lines.map((line) => [run("▌", bar), run(" "), ...line]);
	return inLight(barred, light, 0.3, 0.16).map((line) => row(cut([run(" "), ...line], view.width, "")));
}

/** Lines that belong to the mark above them hang on its light, which falls down the gutter and runs out. */
function hanging(lines: Line[], color: (share: number) => Color): Line[] {
	const last = Math.max(1, lines.length - 1);
	return lines.map((line, index) => [run(" "), run("│", color(index / last)), run(" "), ...line]);
}

const slanted = (line: Line): Line => line.map((one) => ({ ...one, italic: true }));

function thought(view: View, entry: Thought): Row[] {
	const { tones, motion, now } = view;
	const live = entry.end === undefined;
	const parts = partsOf(entry.text.slice(0, entry.shown));
	const act = () => view.toggle(entry);
	const said = parts.map((part) => part.text).join(" ");
	const lit = Math.round(motion.glide(`lantern:${entry.id}`, live ? LANTERN : 0, 260));
	const tail = wrapped(words(said, tones.soft, tones, tones.soft), measure(view)).slice(-LANTERN);
	if (live) {
		const title = parts.at(-1)?.named ? (parts.at(-1)?.title ?? "") : "Thinking";
		const mark = run("◆", ramp(tones.faint, tones.works)(0.35 + 0.65 * breath(now)));
		const inks = [tones.soft, tones.muted, tones.faint];
		const lantern = comingOut(tail, tones.line).map((line, index) => {
			const ink = inks[tail.length - 1 - index] ?? tones.faint;
			return slanted(index === tail.length - 1 ? line : line.map((one) => ({ ...one, fg: ink })));
		});
		// The light is where the thought is, so it is brightest at the last line.
		return [
			row(marked([mark], shimmering(title, now, tones.muted, tones.text)), act),
			...hanging(lantern, ramp(tones.line, mixed(tones.line, tones.works, 0.7))).map((line) => row(line, act)),
		];
	}
	const mark = run("◇", goneDark(view, `thought:${entry.id}`, live, tones.works, tones.faint));
	const named = parts.findLast((part) => part.named);
	const gist = named?.title ?? parts[0]?.title ?? "";
	const open = view.isOpen(entry);
	const head: Line = [run(`Thought for ${lasted((entry.end as number) - entry.start)}`, tones.muted)];
	if (!open) head.push(run(`  ${gist}`, tones.faint, { italic: true }));
	const rows = [row(cut(marked([mark], head), view.width - 2), act)];
	if (open) {
		const body: Line[] = [];
		for (const part of parts) {
			if (body.length > 0) body.push([]);
			if (part.named) body.push([run(part.title, tones.soft, { bold: true })]);
			body.push(...wrapped(words(part.text, tones.muted, tones, tones.soft), measure(view)).map(slanted));
		}
		rows.push(...hanging(body, ramp(tones.faint, tones.line)).map((line) => row(line)));
	} else if (lit > 0) {
		for (const line of tail.slice(-lit))
			rows.push(row(under(slanted(line.map((one) => ({ ...one, fg: tones.line }))))));
	}
	return rows;
}

function diffLines(view: View, diff: Diff[], most = 99): Line[] {
	const { tones } = view;
	const gone = mixed(tones.failed, tones.ground, 0.38);
	const lines = diff.slice(0, most).map((line): Line => {
		const number = String(line.number ?? "").padStart(3);
		const plain = [run(line.text.replace(/\t/g, "  "), line.kind === "-" ? gone : tones.faint)];
		const [sign, ink] =
			line.kind === "+" ? ["+", tones.done] : line.kind === "-" ? ["−", tones.failed] : [" ", tones.faint];
		return [
			run(`${sign} `, ink),
			run(`${number}  `, tones.faint),
			...(line.kind === "+" ? code(line.text, tones) : plain),
		];
	});
	return diff.length > most ? [...lines, more(view, diff.length - most)] : lines;
}

const more = (view: View, lines: number): Line => [run(`       ${lines} more lines  ⌃O`, view.tones.faint)];

/** What a step shows below its line: what it changed, what it says or, once you open it, what it found. */
function bodyOf(view: View, entry: Step): Line[] {
	const { tones } = view;
	const live = entry.end === undefined;
	const open = view.isOpen(entry);
	if (entry.diff) return diffLines(view, entry.diff, open ? 99 : DIFF_LINES);
	if (entry.tool === "write" && entry.content) {
		const shown = open ? entry.content : entry.content.slice(0, 5);
		const lines = diffLines(
			view,
			shown.map((text, index): Diff => ({ kind: "+", number: index + 1, text })),
		);
		const hidden = entry.content.length - shown.length;
		return hidden > 0 ? [...lines, more(view, hidden)] : lines;
	}
	if (entry.tool === "run") {
		const said = entry.output.slice(0, entry.shown);
		const most = open ? said.length : live || entry.failed ? 4 : 0;
		return (most > 0 ? said.slice(-most) : []).map((line, index) => {
			const dark = live && !open && said.length > most && index === 0;
			const ink = dark ? tones.faint : /error/.test(line) ? tones.failed : tones.muted;
			return line.startsWith("✓")
				? [run("✓", dark ? tones.faint : tones.done), run(line.slice(1), ink)]
				: [run(line, ink)];
		});
	}
	if (open && entry.content)
		return entry.content.map((text, index) => [
			run(`${String(index + 1).padStart(3)}  `, tones.faint),
			...code(text, tones, tones.soft),
		]);
	return open ? entry.output.map((text) => [run(text.replace(/\t/g, " "), tones.muted)]) : [];
}

function step(view: View, entry: Step): Row[] {
	const { tones, now } = view;
	const live = entry.end === undefined;
	const act = () => view.toggle(entry);
	const changes = entry.added !== undefined;
	// What only looked around goes dark; a change lasts, so its mark stays lit, and so does that of what failed.
	const rest = entry.failed ? tones.failed : changes ? mixed(tones.line, tones.done, 0.7) : tones.line;
	const mark = live
		? run("●", ramp(tones.line, tones.works)(0.25 + 0.75 * breath(now, 1400)))
		: run("●", goneDark(view, `step:${entry.id}`, live, entry.failed ? tones.failed : tones.done, rest));
	const took = (live ? view.session.time : (entry.end as number)) - entry.start;
	const head: Line = [];
	if (entry.tool === "run") {
		head.push(run("$ ", tones.faint));
		if (live) head.push(...shimmering(entry.target, now, tones.soft, tones.text));
		else head.push(run(entry.target, tones.soft));
	} else if (live) head.push(...shimmering(`${doing(entry.tool)} ${entry.target}`, now, tones.soft, tones.text));
	else head.push(run(`${did(entry.tool)} `, tones.muted), run(entry.target, changes ? tones.text : tones.soft));
	if (live && took > 1000) head.push(run(`  ${lasted(took)}`, tones.faint));
	if (!live && changes) {
		head.push(run(`  +${entry.added}`, tones.done));
		if (entry.removed) head.push(run(` −${entry.removed}`, tones.failed));
	}
	if (!live && entry.figure) head.push(run(`  ${entry.figure}`, entry.failed ? tones.failed : tones.faint));
	if (!live && entry.tool === "run" && took > 900) head.push(run(`  ${lasted(took)}`, tones.faint));

	const falls = live
		? ramp(tones.line, mixed(tones.line, tones.works, 0.7))
		: entry.failed
			? ramp(mixed(tones.line, tones.failed, 0.8), mixed(tones.line, tones.failed, 0.25))
			: changes
				? ramp(mixed(tones.line, tones.done, 0.6), tones.line)
				: ramp(tones.faint, tones.line);
	const body = bodyOf(view, entry).map((line) => [run(" "), ...line]);
	return [marked([mark], head), ...hanging(body, falls)].map((line) => row(cut(line, view.width - 1), act));
}

function prose(view: View, text: string, live: boolean): Row[] {
	const { tones } = view;
	const rows: Row[] = [];
	const blocks = blocksOf(text);
	blocks.forEach((block, index) => {
		if (index > 0) rows.push(blank());
		const last = live && index === blocks.length - 1;
		const lit = (lines: Line[]) => (last ? comingOut(lines, tones.line) : lines);
		if (block.type === "text")
			rows.push(...lit(wrapped(words(block.text, tones.text, tones), measure(view))).map((line) => row(under(line))));
		if (block.type === "list") {
			block.items.forEach((item, at) => {
				const lines = wrapped(words(item, tones.text, tones), measure(view) - 2);
				(at === block.items.length - 1 ? lit(lines) : lines).forEach((line, part) => {
					rows.push(row(under([run(part === 0 ? "· " : "  ", tones.muted), ...line])));
				});
			});
		}
		if (block.type === "code") {
			for (const line of block.lines) rows.push(row(cut(under(code(line, tones), 2), view.width - 1)));
		}
		if (block.type === "table") {
			const all = [block.head, ...block.rows];
			const wide = block.head.map((_, column) =>
				Math.max(...all.map((cells) => width(words(cells[column] ?? "", tones.text, tones)))),
			);
			all.forEach((cells, at) => {
				const line = cells.flatMap((cell, column) => [
					...filled(words(cell, at === 0 ? tones.muted : tones.text, tones), wide[column] ?? 0),
					run("   "),
				]);
				rows.push(row(cut(under(line), view.width - 1)));
				if (at === 0) rows.push(row(under(wide.flatMap((each) => [run("─".repeat(each), tones.line), run("   ")]))));
			});
		}
	});
	return rows;
}

function entryRows(view: View, entry: Entry): Row[] {
	const { tones } = view;
	switch (entry.kind) {
		case "thought":
			return thought(view, entry);
		case "say":
			return prose(view, entry.text.slice(0, entry.shown), entry.end === undefined);
		case "step":
			return step(view, entry);
		case "ask": {
			if (!entry.answers) return [];
			// What you answered is yours as well, so it has your bar, but no light, as it is not what began the turn.
			const wide = Math.max(...entry.answers.map((answer) => answer.name.length)) + 2;
			const bar = goneDark(view, `asked:${entry.id}`, entry.end === undefined, tones.asks, tones.accent, 1200);
			return entry.answers
				.flatMap((answer): Line[] => {
					const says = [...answer.picked, ...(answer.own ? [`“${answer.own}”`] : [])].join(", ") || "nothing";
					return [
						[run(answer.name.padEnd(wide), tones.muted), run(says, tones.text)],
						...answer.notes.map((note) => [run(" ".repeat(wide)), run(`“${note.says}”`, tones.soft)]),
					];
				})
				.map((line) => row(cut(marked([run("▌", bar)], line), view.width - 1)));
		}
		case "end": {
			const facts = [
				entry.stopped ? "stopped" : lasted(entry.ms),
				...(entry.steps > 0 ? [many(entry.steps, "step")] : []),
				...(entry.files > 0 ? [many(entry.files, "file")] : []),
			].join(" · ");
			const line: Line = [run("─ ", tones.line), run(facts, tones.faint)];
			if (entry.added) line.push(run(` +${entry.added}`, tones.done), run(` −${entry.removed}`, tones.failed));
			line.push(run(" "));
			// The rule runs out into the dark.
			const rest = Math.max(0, Math.min(view.width - 3, MEASURE) - width(line));
			const drawn = Math.round(rest * view.motion.settled(`end:${entry.id}`, entry.id, 500, true));
			const fall = ramp(tones.line, tones.ground);
			for (let at = 0; at < drawn; at += 4) line.push(run("─".repeat(Math.min(4, drawn - at)), fall(at / rest)));
			return [row([run(" "), ...line])];
		}
	}
}

/** Steps that only look stand close to each other; whatever says or changes something has air around it. */
const isQuiet = (entry: Entry): boolean => entry.kind === "step" && (entry.tool === "read" || entry.tool === "search");

function page(view: View): Row[] {
	if (view.session.turns.length === 0) return landing(view);
	const rows: Row[] = [];
	for (const turn of view.session.turns) {
		rows.push(blank(), ...you(view, turn));
		let quiet = false;
		for (const entry of turn.entries) {
			const drawn = entryRows(view, entry);
			if (drawn.length === 0) continue;
			const now = isQuiet(entry) && drawn.length === 1;
			if (!(quiet && now)) rows.push(blank());
			rows.push(...drawn);
			quiet = now;
		}
	}
	rows.push(blank());
	return [...rows, ...leaving(view, rows.length)];
}

interface Hollow {
	left?: Line;
	right?: Line;
	below?: Line;
	belowRight?: Line;
	body: Row[];
	/** The edge's color at a place along it: from the upper left corner clockwise, as a share of the way round. */
	edge: (around: number) => Color;
}

/** The hollow you write into: a thin round frame with labels set into its edge. */
function hollow(view: View, { left = [], right = [], below = [], belowRight = [], body, edge }: Hollow): Row[] {
	const wide = view.width;
	const inner = wide - 4;
	const round = 2 * wide + 2 * body.length;
	const above = (column: number) => column / round;
	const beneath = (column: number) => (wide + body.length + (wide - column)) / round;
	const side = (start: string, one: Line, other: Line, end: string, place: (column: number) => number): Line => {
		const label = (line: Line) => (line.length > 0 ? [run(" "), ...line, run(" ")] : []);
		const room = wide - 4;
		const far = label(other);
		const near = cut(label(one), Math.max(0, room - (width(far) > 0 ? width(far) + 2 : 0)));
		const shown = width(near) + width(far) + 1 <= room ? far : [];
		const rule = room - width(near) - width(shown);
		const line: Line = [run(`${start}─`, edge(place(0))), ...near];
		const from = 2 + width(near);
		for (let at = 0; at < rule; at += 2) line.push(run("─".repeat(Math.min(2, rule - at)), edge(place(from + at))));
		return [...line, ...shown, run(`─${end}`, edge(place(wide - 1)))];
	};
	return [
		row(side("╭", left, right, "╮", above)),
		...body.map((each, index) => ({
			...each,
			line: [
				run("│ ", edge((round - index - 1) / round)),
				...filled(each.line, inner),
				run(" │", edge((wide + index) / round)),
			],
		})),
		row(side("╰", below, belowRight, "╯", beneath)),
	];
}

function hints(view: View, keys: [string, string][]): Line {
	return keys.flatMap(([key, does], index) => [
		run(`${index > 0 ? "  " : ""}${key}`, view.tones.soft),
		run(` ${does}`, view.tones.muted),
	]);
}

function form(view: View): Row[] {
	const { tones, session, motion, now } = view;
	const asked = session.form;
	if (!asked) return [];
	const inner = view.width - 4;
	const glow = ramp(mixed(tones.line, tones.asks, 0.45), tones.asks);
	const body: Row[] = [];
	const names: Line = asked.questions.flatMap((question, at) => {
		const here = at === asked.at;
		return [
			run(at > 0 ? "  " : "", tones.muted),
			run(question.name, here ? tones.asks : tones.muted, { bold: here }),
			run(asked.isAnswered(at) && !here ? " ✓" : "", tones.done),
		];
	});
	if (asked.questions.length > 1)
		names.push(run("  Send", asked.reviewing ? tones.asks : tones.faint, { bold: asked.reviewing }));

	const answerRow = (index: number, label: Line, more: Line[] = []) => {
		const here = asked.row === index;
		const lit = here ? motion.settled(`at:${asked.at}:${index}`, here, 160) : 1;
		const mark = here ? run("❯ ", ramp(tones.line, tones.asks)(lit)) : run("  ");
		body.push(
			row([mark, run(`${index + 1}. `, here ? tones.asks : tones.faint), ...label], () => view.take(index)),
			...more.map((line) => row([run("     "), ...line], () => view.take(index))),
		);
	};

	body.push(blank());
	if (asked.reviewing) {
		const wide = Math.max(...asked.questions.map((question) => question.name.length)) + 3;
		body.push(row([run("Send these answers?", tones.text, { bold: true })]), blank());
		for (const answer of asked.answers()) {
			const says = [...answer.picked, ...(answer.own ? [`“${answer.own}”`] : [])].join(", ") || "nothing";
			body.push(row([run(answer.name.padEnd(wide), tones.muted), run(says, tones.text)]));
			for (const note of answer.notes) body.push(row([run(" ".repeat(wide)), run(`“${note.says}”`, tones.muted)]));
		}
		body.push(blank());
		answerRow(0, [run("Send", asked.row === 0 ? tones.text : tones.soft, { bold: asked.row === 0 })]);
		answerRow(1, [run("Change an answer", asked.row === 1 ? tones.text : tones.soft, { bold: asked.row === 1 })]);
	} else {
		const question = asked.question;
		if (!question) return [];
		body.push(...wrapped([run(question.asks, tones.text, { bold: true })], inner).map((line) => row(line)), blank());
		if (question.edit) body.push(...diffLines(view, question.edit.diff).map((line) => row(line)), blank());
		const first = body.length;
		const beside = inner >= 96 && question.options.some((option) => option.sample);
		const column = beside ? Math.floor(inner * 0.5) : inner;
		question.options.forEach((option, index) => {
			const here = asked.row === index;
			const picked = asked.picked[asked.at]?.has(index) === true;
			const label: Line = [];
			if (question.several) label.push(run(picked ? "● " : "○ ", picked ? tones.done : tones.faint));
			label.push(run(option.label, here ? tones.text : tones.soft, { bold: here }));
			if (option.recommended) label.push(run("  recommended", here ? tones.muted : tones.faint));
			const more: Line[] = [];
			const indent = question.several ? "  " : "";
			const room = column - 7 - indent.length;
			if (option.about) {
				for (const line of wrapped([run(option.about, here ? tones.soft : tones.faint)], room))
					more.push([run(indent), ...line]);
			}
			const note = asked.note(index);
			if (asked.writing?.what === "note" && here)
				more.push([run(`${indent}“`, tones.accent), ...view.typed(Math.min(64, room - 1))]);
			else if (note) more.push([run(`${indent}“${note}”`, tones.accent)]);
			answerRow(index, label, more);
		});
		const last = question.options.length;
		const own = asked.own[asked.at];
		const here = asked.row === last;
		answerRow(
			last,
			asked.writing?.what === "own"
				? view.typed(inner - 8)
				: own
					? [run(`“${own}”`, tones.text)]
					: [run(question.own ?? "Something else…", here ? tones.text : tones.muted, { bold: here })],
		);
		const sample = question.options[asked.row]?.sample;
		if (beside) {
			const at = column + 1;
			const fresh = motion.settled(`sample:${asked.at}`, asked.row, 260);
			for (let line = first; line < body.length; line++) {
				const text = sample?.[line - first - 1];
				const shown = text
					? code(text, tones).map((one) => ({ ...one, fg: mixed(tones.line, one.fg ?? tones.text, fresh) }))
					: [];
				const each = body[line] as Row;
				body[line] = {
					...each,
					line: [...filled(each.line, at), run("▏ ", mixed(tones.line, tones.asks, 0.3)), ...shown],
				};
			}
		}
	}
	body.push(blank());

	// It opens upward, as light spreads.
	const tall = Math.max(1, Math.round(motion.glide("form", body.length, 240, 1)));
	const writing = asked.writing !== undefined;
	const several = asked.question?.several;
	const keys: [string, string][] = writing
		? [
				["↵", "done"],
				["esc", "leave it"],
			]
		: asked.reviewing
			? [
					["↵", "send"],
					["esc", "back"],
				]
			: [
					["↑↓", "choose"],
					...(several
						? ([
								["space", "tick"],
								["↵", "go on"],
							] as [string, string][])
						: ([["↵", "pick"]] as [string, string][])),
					["⇥", "add a note"],
					["esc", asked.at > 0 ? "back" : "stop"],
				];
	return hollow(view, {
		left: names,
		right: asked.reviewing ? [] : [run("or just type", tones.muted)],
		below: hints(view, keys),
		body: body.slice(-tall),
		edge: () => glow(0.35 + 0.65 * breath(now, 2400)),
	});
}

function composer(view: View): Row[] {
	const { tones, session, motion, now } = view;
	const inner = view.width - 4;
	const working = session.working;
	const body: Row[] = [];
	const { menu, picker } = view;
	if (picker) {
		body.push(blank());
		picker.items.forEach((model, index) => {
			const here = index === picker.at;
			const bar = Math.round(model.used * 8);
			body.push(
				row(
					spread(
						[
							run(here ? "❯ " : "  ", tones.accent),
							run(model.name.padEnd(20), here ? tones.text : tones.soft, { bold: here }),
							run(model.account.padEnd(11), here ? tones.soft : tones.muted),
							run(model.note ?? "", tones.faint),
						],
						[
							run("━".repeat(bar), fuel(tones, model.used)),
							run("━".repeat(8 - bar), tones.line),
							run(`${String(Math.round(model.used * 100)).padStart(4)}%`, fuel(tones, model.used)),
							run(model.resets.padStart(11), tones.faint),
						],
						inner,
					),
					() => view.choose(index),
				),
			);
		});
		body.push(blank());
		const tall = Math.max(1, Math.round(motion.glide("picker", body.length, 200, 1)));
		return hollow(view, {
			left: [run("Model", tones.text, { bold: true })],
			below: hints(view, [
				["↑↓", "choose"],
				["↵", "take it"],
				["esc", "leave it"],
			]),
			body: body.slice(0, tall),
			edge: () => mixed(tones.line, tones.accent, 0.35),
		});
	}
	motion.forget("picker");
	const prompt = run("❯ ", working ? tones.muted : tones.accent);
	const lines = view.input(inner - 2);
	if (view.hint !== undefined) {
		body.push(
			row([
				prompt,
				run(view.hint.slice(0, 1), tones.ground, { bg: tones.soft }),
				run(view.hint.slice(1), tones.faint),
				run("  ↵", tones.muted),
			]),
		);
	} else
		lines.forEach((line, index) => {
			body.push(row([index === 0 ? prompt : run("  "), ...line]));
		});
	if (menu) {
		body.push(blank());
		menu.items.forEach((command, index) => {
			const here = index === menu.at;
			body.push(
				row([
					run(here ? "❯ " : "  ", tones.accent),
					run(`/${command.name}`.padEnd(12), here ? tones.text : tones.soft, { bold: here }),
					run(command.does, here ? tones.soft : tones.faint),
				]),
			);
		});
	}
	const ended = session.turns.filter((turn) => turn.entries.at(-1)?.kind === "end").length;
	const done = motion.settled("ended", ended, 1100);
	const flash = ramp(tones.done, tones.line);
	const walk = ramp(tones.line, tones.works);
	const rests = ramp(tones.line, tones.accent);
	// The lamp is in the box: it goes around its edge while the agent works, and else burns in the corner where you write.
	const since = motion.age("walk", working ? session.turn?.id : undefined);
	const at = working && !motion.still ? (since / 4200) % 1 : 0;
	const reach = 0.075;
	const strength = working ? Math.min(1, since / 500) : lampInBox(view) * 0.8;
	const edge = (around: number): Color => {
		if (!working && done < 1) return flash(done);
		const straight = Math.abs(around - at);
		const away = Math.min(straight, 1 - straight);
		const falls = away > reach ? 0 : 0.5 * (1 + Math.cos((Math.PI * away) / reach)) * strength;
		return (working ? walk : rests)(falls);
	};
	const left: Line = [];
	if (working) {
		const took = session.time - (session.turn?.start ?? 0);
		left.push(...shimmering(activity(session), now, tones.soft, tones.text), run(`  ${lasted(took)}`, tones.faint));
	}
	const right: Line = [];
	if (session.plan) {
		const { name, steps, done: ready } = session.plan;
		right.push(
			run(`${name} `, tones.muted),
			run("▪".repeat(ready), tones.done),
			run("▫".repeat(steps.length - ready), tones.faint),
		);
	}
	const chosen = MODELS[view.model];
	const model = [
		run(chosen?.name ?? "", tones.soft),
		run(` ${chosen?.account} · high · `, tones.muted),
		run(`${Math.round(session.context * 100)}% full`, fuel(tones, session.context)),
	];
	return hollow(view, {
		left,
		right,
		below: working ? hints(view, [["esc", "stop"]]) : [],
		belowRight: model,
		body,
		edge,
	});
}

function dock(view: View): Row[] {
	const { tones, session, now } = view;
	const rows: Row[] = [];
	for (const text of view.queued)
		rows.push(row(cut(under([run("↳ ", tones.muted), run(text, tones.muted)]), view.width - 1)));
	const { toast } = session;
	if (toast) {
		const age = now - toast.at;
		if (age > 9000) session.toast = undefined;
		else {
			const lit = Math.min(1, age / 300, (9000 - age) / 900);
			const ink = (color: Color) => mixed(tones.ground, color, lit);
			const line = [
				run("● ", ink(ramp(tones.faint, tones.asks)(0.4 + 0.6 * breath(now)))),
				run(`${toast.from}  `, ink(tones.soft)),
				run(toast.text, ink(tones.asks)),
				run("  "),
			];
			rows.push(row([run(" ".repeat(Math.max(0, view.width - width(line) - 1))), ...line]));
		}
	}
	if (session.form) rows.push(...form(view));
	else {
		view.motion.forget("form");
		rows.push(...composer(view));
	}
	const meter = (name: string, used: number, resets: string): Line => {
		const bar = Math.round(view.motion.glide(`meter:${name}`, used, 900, 0) * 8);
		return [
			run(`${name} `, tones.faint),
			run("━".repeat(bar), fuel(tones, used)),
			run("━".repeat(8 - bar), tones.line),
			run(` ${Math.round(used * 100)}%`, tones.muted),
			run(resets, tones.faint),
		];
	};
	const left = [
		{ line: [run(`  ${HOME.project}`, tones.muted)], rank: 0 },
		{ line: [run(`  ${HOME.branch}`, tones.faint)], rank: 1 },
	];
	const right = [
		{ line: [...meter("5h", 0.26, " 3h 48m"), run("  ")], rank: 2 },
		{ line: [run(" "), ...meter("week", 0.14, ""), run("  ")], rank: 3 },
	];
	rows.push(row(between(left, right, view.width)));
	return rows;
}

function sheet(view: View): Row[] {
	const { tones, now } = view;
	const rows: Row[] = [blank()];
	const room = Math.min(measure(view), 88);
	const say = (text: string, ink = tones.soft) =>
		rows.push(...wrapped(words(text, ink, tones), room).map((line) => row(under(line))));
	const title = (text: string) => rows.push(blank(), row(under([run(text, tones.text, { bold: true })])));
	const point = (mark: Line, name: string, text: string) => {
		wrapped(words(text, tones.muted, tones), room - 20).forEach((line, index) => {
			const first = marked(mark, [run(name.padEnd(20), tones.soft), ...line]);
			rows.push(row(index === 0 ? first : under([run(" ".repeat(20)), ...line])));
		});
	};
	const rule = (name: string, text: string) => point([run("·", tones.faint)], name, text);
	rows.push(row(marked([run("◆", lampColor(tones))], [run("Lamplight", tones.text, { bold: true })])));
	say("There is one light, and it is where you should look. What it has left goes dark, but stays where it was.");
	title("What it holds to");
	rule(
		"One light",
		"It is at home in the O of Castro, goes to the task you are on or to the pointer, comes down into the box as you write, and goes around it while the agent works. A question turns it amber.",
	);
	rule(
		"Light is attention",
		"Color is only for what goes on, waits or lasts. What only looked around goes dark; a change keeps its green, and a failure its red.",
	);
	rule(
		"Your words are lit",
		"What you say lies in a light of its own that runs out into the dark, so in a long session you find your way by it.",
	);
	rule(
		"One column",
		"Everything has the same left edge, with a mark in the gutter before it. What belongs to a mark hangs on a thread of its light. No boxes, and what you copy is the words alone.",
	);
	rule("Air by meaning", "Looking around stands close together. Words, changes and questions have a line of air.");
	title("Marks");
	point([run("▌", tones.accent)], "You", "What you said, and below it what you answered.");
	point(
		[run("◆", ramp(tones.faint, tones.works)(breath(now)))],
		"Thinking",
		"Its last three lines lean, as thoughts do, and the thread burns at the newest. ⌃T reads all of it.",
	);
	point([run("◇", tones.faint)], "Thought", "One line once it is over: how long, and what it came to.");
	point(
		[run("●", ramp(tones.line, tones.works)(breath(now, 1400)))],
		"At work",
		"Its last lines come out of the dark below it.",
	);
	point([run("●", tones.line)], "Looked around", "One line with what came of it. ⌃O reads more.");
	point([run("●", mixed(tones.line, tones.done, 0.7))], "Changed something", "The change hangs on a green thread.");
	point([run("●", tones.failed)], "Failed", "Its last words hang on a red one.");
	title("Inks");
	rows.push(
		row(
			under([
				run("read  ", tones.text),
				run("goes with it  ", tones.soft),
				run("label  ", tones.muted),
				run("over  ", tones.faint),
				run("thought", tones.muted, { italic: true }),
			]),
		),
		row(
			under([
				run("● works   ", tones.works),
				run("● asks   ", tones.asks),
				run("● done   ", tones.done),
				run("● failed", tones.failed),
			]),
		),
	);
	title("Motion");
	rule("The landing", "The lamp comes out of the box and is home in 1.9 s. Any key goes before it.");
	rule("Going somewhere", "0.4 s, on a spring, wherever it is called to.");
	rule("Breath", "1.8 s for whatever is at work. At home the lamp breathes slower, and rests after half a minute.");
	rule("Going dark", "0.9 s, as something ends.");
	rule("Coming out", "New words come out of the dark over their last 28 letters.");
	title("What it costs");
	say(
		"The room is only there before the first message, and while the lamp is on its way the whole page is drawn 30 times a second.",
		tones.muted,
	);
	rows.push(blank());
	return rows;
}

export const lamplight: Look = { name: "Lamplight", idea: "order by light", offersTasks: true, page, dock, sheet };
