// Ledger: order comes from line. Every step is an entry with its name, what it was about, its figure and its time, each
// in a column of its own, so a turn reads down like a page of accounts, with a total under a rule. A hairline sets
// apart, a heavy line is where you are needed, and nothing glows: rules draw themselves, and figures count.
import {
	between,
	blank,
	blocksOf,
	code,
	cut,
	filled,
	type Line,
	type Row,
	row,
	run,
	spread,
	width,
	words,
	wrapped,
} from "./ink.ts";
import { HOME, type Look, MODELS, many, type View } from "./look.ts";
import {
	type Diff,
	type Entry,
	lasted,
	partsOf,
	type Step,
	type Thought,
	type Tool,
	type Turn,
	thousands,
} from "./session.ts";
import { mixed } from "./tones.ts";

const LABEL = 9;
const FIGURE = 12;
const TIME = 7;
const MEASURE = 92;
const NAMES: Record<Tool, string> = { read: "read", search: "search", edit: "edit", write: "write", run: "run" };

const page = (view: View): number => Math.min(view.width - 3, 132);
const column = (view: View): number => page(view) - LABEL;
const body = (view: View): number => page(view) - LABEL - FIGURE - TIME;

interface Cells {
	label?: Line;
	text: Line;
	figure?: Line;
	time?: Line;
	/** What stands in the margin before it. */
	margin?: Line;
}

/** One entry: its name, what it is about, its figure and its time, each in its column. */
function entry(view: View, { label = [], text, figure = [], time = [], margin = [] }: Cells): Line {
	const right = (line: Line, room: number): Line => [run(" ".repeat(Math.max(0, room - width(line)))), ...line];
	return [
		...filled(margin, 2),
		...filled(label, LABEL),
		...filled(text, body(view) - 1),
		run(" "),
		...right(figure, FIGURE),
		...right(time, TIME),
	];
}

/** Text in the second column, which may go on under the figures. */
const under = (view: View, line: Line, label: Line = []): Line => [
	run("  "),
	...filled(label, LABEL),
	...cut(line, column(view)),
];

/** A rule, which draws itself from the left as it comes. */
function rule(view: View, name: string, end: Line = [], heavy = false, color = view.tones.line): Line {
	const drawn = view.motion.settled(`rule:${name}`, name, 340, true);
	const room = page(view) - (width(end) > 0 ? width(end) + 3 : 0);
	const sign = heavy ? "━" : "─";
	const line: Line = [run("  "), run(sign.repeat(Math.round(room * drawn)), color)];
	if (drawn < 1 || width(end) === 0) return line;
	return [...line, run(" "), ...end, run(` ${sign}`, color)];
}

function thought(view: View, each: Thought): Row[] {
	const { tones, session, motion } = view;
	const live = each.end === undefined;
	const parts = partsOf(each.text.slice(0, each.shown));
	const whole = partsOf(each.text);
	const rate = each.ms / each.text.length;
	const act = () => view.toggle(each);
	const open = view.isOpen(each);
	const time = (ms: number, ink = tones.faint): Line => [run(lasted(ms), ink)];
	const took = (index: number) => {
		const from = whole[index]?.from ?? 0;
		return ((whole[index + 1]?.from ?? each.text.length) - from) * rate;
	};
	const rows: Row[] = [];
	if (live) {
		parts.forEach((part, index) => {
			const now = index === parts.length - 1;
			const since = session.time - each.start - (whole[index]?.from ?? 0) * rate;
			const done = part.named || !now;
			rows.push(
				row(
					entry(view, {
						label: index === 0 ? [run("think", tones.works)] : [],
						text: [run(done ? part.title : "…", now ? tones.text : tones.muted)],
						time: time(now ? since : took(index), now ? tones.works : tones.faint),
						margin: now ? [run("▸", tones.works)] : [],
					}),
					act,
				),
			);
		});
		// What it writes runs by on one line, as on a tape.
		const room = body(view) - 3;
		const said = (parts.at(-1)?.text ?? "").replace(/`/g, "");
		const tape = said.length > room ? `…${said.slice(1 - room)}` : said;
		rows.push(row(under(view, [run(tape, tones.muted), run("▌", tones.works)]), act));
		return rows;
	}
	const name = parts.findLast((part) => part.named)?.title ?? parts[0]?.title ?? "";
	const notes = many(parts.length, "note");
	const landed = motion.settled(`landed:${each.id}`, live, 500);
	rows.push(
		row(
			entry(view, {
				label: [run("think", tones.muted)],
				text: [run(open ? "" : name, tones.muted)],
				figure: [run(notes, tones.faint)],
				time: time((each.end as number) - each.start, mixed(tones.text, tones.faint, landed)),
			}),
			act,
		),
	);
	if (open) {
		parts.forEach((part, index) => {
			const lines = wrapped(words(part.text, tones.muted, tones, tones.soft), Math.min(MEASURE, body(view)) - 4);
			const number = run(`${index + 1}  `, tones.faint);
			// A note without a title of its own begins with its words.
			const first = part.named ? [run(part.title, tones.text)] : (lines.shift() ?? []);
			rows.push(row(entry(view, { text: [number, ...first], time: time(took(index)) })));
			for (const line of lines) rows.push(row(under(view, [run("   "), ...line])));
		});
	}
	return rows;
}

function diffLine(view: View, line: Diff, room: number): Line {
	const { tones } = view;
	const text = line.text.replace(/\t/g, "  ");
	const [sign, ink] =
		line.kind === "+" ? ["+", tones.done] : line.kind === "-" ? ["−", tones.failed] : [" ", tones.faint];
	const shown =
		line.kind === "+"
			? code(line.text, tones)
			: [run(text, line.kind === "-" ? mixed(tones.failed, tones.ground, 0.3) : tones.muted)];
	return cut([run(`${String(line.number ?? "").padStart(4)} `, tones.faint), run(`${sign} `, ink), ...shown], room);
}

/** A change as two accounts beside each other where there is room, what was and what is, or else as one. */
function diffRows(view: View, diff: Diff[], room: number, most = 99): Line[] {
	const { tones } = view;
	const half = Math.floor((room - 3) / 2);
	if (half < 58) {
		const lines = diff.slice(0, most).map((line) => diffLine(view, line, room));
		if (diff.length > most) lines.push([run(`     ${diff.length - most} more lines  ⌃O`, tones.faint)]);
		return lines;
	}
	const lines: Line[] = [];
	let old: Diff[] = [];
	let fresh: Diff[] = [];
	const settle = () => {
		for (let at = 0; at < Math.max(old.length, fresh.length); at++) {
			const [left, right] = [old[at], fresh[at]];
			lines.push([
				...filled(left ? diffLine(view, left, half) : [], half),
				run(" │ ", tones.line),
				...(right ? diffLine(view, right, half) : []),
			]);
		}
		old = [];
		fresh = [];
	};
	for (const line of diff) {
		if (line.kind === "-") old.push(line);
		else if (line.kind === "+") fresh.push(line);
		else {
			settle();
			lines.push([...filled(diffLine(view, line, half), half), run(" │ ", tones.line), ...diffLine(view, line, half)]);
		}
	}
	settle();
	return lines;
}

function step(view: View, each: Step): Row[] {
	const { tones, session, motion } = view;
	const live = each.end === undefined;
	const open = view.isOpen(each);
	const act = () => view.toggle(each);
	const took = (live ? session.time : (each.end as number)) - each.start;
	const landed = motion.settled(`landed:${each.id}`, live, 500);
	const count = (value: number) => Math.round(value * landed);
	const figure: Line = [];
	if (!live && each.added !== undefined) {
		figure.push(run(`+${count(each.added)}`, tones.done));
		if (each.removed) figure.push(run(` −${count(each.removed)}`, tones.failed));
	} else if (!live && each.figure)
		figure.push(run(each.figure, each.failed ? tones.failed : mixed(tones.text, tones.muted, landed)));
	const rows = [
		row(
			entry(view, {
				label: [run(NAMES[each.tool], live ? tones.works : each.failed ? tones.failed : tones.muted)],
				text: [run(each.target, live || landed < 1 ? tones.text : tones.soft)],
				figure,
				time: [run(lasted(took), live ? tones.works : mixed(tones.text, tones.faint, landed))],
				margin: live ? [run("▸", tones.works)] : [],
			}),
			act,
		),
	];
	if (each.tool === "run") {
		const said = each.output.slice(0, each.shown);
		if (live && !open) {
			const tape = said.findLast((line) => line.trim() !== "") ?? "";
			rows.push(row(under(view, [run(tape, tones.muted), run("▌", tones.works)]), act));
		} else if (open || each.failed) {
			for (const line of open ? said : said.slice(-4))
				rows.push(row(under(view, [run(line, /error/.test(line) ? tones.failed : tones.muted)]), act));
		}
	}
	if (each.diff)
		for (const line of diffRows(view, each.diff, column(view), open ? 99 : 12)) rows.push(row(under(view, line), act));
	if (each.tool === "write" && each.content) {
		const shown = open ? each.content : each.content.slice(0, 5);
		shown.forEach((text, index) => {
			rows.push(row(under(view, diffLine(view, { kind: "+", number: index + 1, text }, column(view))), act));
		});
		if (shown.length < each.content.length)
			rows.push(row(under(view, [run(`     ${each.content.length - shown.length} more lines  ⌃O`, tones.faint)]), act));
	}
	if (open && each.tool === "read" && each.content) {
		each.content.forEach((text, index) => {
			rows.push(
				row(under(view, [run(`${String(index + 1).padStart(4)}  `, tones.faint), ...code(text, tones, tones.soft)])),
			);
		});
	}
	if (open && each.tool === "search")
		for (const text of each.output) rows.push(row(under(view, [run(text.replace(/\t/g, " "), tones.muted)])));
	return rows;
}

function prose(view: View, text: string, live: boolean): Row[] {
	const { tones } = view;
	const room = Math.min(MEASURE, column(view));
	const rows: Row[] = [];
	const blocks = blocksOf(text);
	blocks.forEach((block, index) => {
		if (index > 0) rows.push(blank());
		const last = live && index === blocks.length - 1;
		const lines: Line[] = [];
		if (block.type === "text") lines.push(...wrapped(words(block.text, tones.text, tones), room));
		if (block.type === "list") {
			for (const item of block.items)
				wrapped(words(item, tones.text, tones), room - 2).forEach((line, part) => {
					lines.push([run(part === 0 ? "– " : "  ", tones.muted), ...line]);
				});
		}
		if (block.type === "code") {
			block.lines.forEach((line, at) => {
				lines.push([run(`${String(at + 1).padStart(4)}  `, tones.faint), ...code(line, tones)]);
			});
		}
		if (block.type === "table") {
			const all = [block.head, ...block.rows];
			const wide = block.head.map((_, at) =>
				Math.max(...all.map((cells) => width(words(cells[at] ?? "", tones.text, tones)))),
			);
			const across = run("─".repeat(wide.reduce((sum, each) => sum + each + 3, -3)), tones.line);
			lines.push([across]);
			all.forEach((cells, at) => {
				lines.push(
					cells.flatMap((cell, index) => [
						...filled(words(cell, at === 0 ? tones.muted : tones.text, tones), wide[index] ?? 0),
						run("   "),
					]),
				);
				if (at === 0) lines.push([across]);
			});
			lines.push([across]);
		}
		if (last && lines.length > 0) lines[lines.length - 1]?.push(run("▌", tones.works));
		rows.push(...lines.map((line) => row(under(view, line))));
	});
	const first = rows[0];
	if (first) first.line = under(view, first.line.slice(2), [run("castro", tones.accent)]);
	return rows;
}

function rowsOf(view: View, turn: Turn, each: Entry): Row[] {
	const { tones, motion } = view;
	switch (each.kind) {
		case "thought":
			return thought(view, each);
		case "say":
			return prose(view, each.text.slice(0, each.shown), each.end === undefined);
		case "step":
			return step(view, each);
		case "ask":
			return (each.answers ?? []).flatMap((answer, index) => {
				const says = [...answer.picked, ...(answer.own ? [`“${answer.own}”`] : [])].join(", ") || "nothing";
				return [
					row(under(view, [run(answer.asks, tones.muted)], index === 0 ? [run("ask", tones.muted)] : [])),
					row(under(view, [run(says, tones.text, { bold: true })])),
					...answer.notes.map((note) => row(under(view, [run(`“${note.says}”`, tones.soft)]))),
				];
			});
		case "end": {
			const counted = motion.settled(`total:${each.id}`, each.id, 600, true);
			const facts = [
				many(each.steps, "step"),
				...(each.files > 0 ? [many(each.files, "file")] : []),
				`${thousands(each.tokens)} tokens`,
			];
			const figure: Line = each.added
				? [
						run(`+${Math.round(each.added * counted)}`, tones.done, { bold: true }),
						run(` −${Math.round(each.removed * counted)}`, tones.failed, { bold: true }),
					]
				: [];
			return [
				row(rule(view, `end:${turn.id}`)),
				row(
					entry(view, {
						label: [run(each.stopped ? "stopped" : "total", tones.text, { bold: true })],
						text: [run(facts.join(", "), tones.soft)],
						figure,
						time: [run(lasted(each.ms * counted), tones.text, { bold: true })],
					}),
				),
			];
		}
	}
}

function home(view: View): Row[] {
	const { tones, motion } = view;
	const counted = motion.settled("home", "home", 700, true);
	const rows = [
		blank(),
		row(rule(view, "home", [run(HOME.version, tones.faint)], false)),
		row(
			under(
				view,
				[run(HOME.project, tones.text, { bold: true }), run(`  on ${HOME.branch}`, tones.muted)],
				[run("castro", tones.accent, { bold: true })],
			),
		),
		blank(),
	];
	HOME.tasks.forEach((task, index) => {
		rows.push(
			row(
				entry(view, {
					label: index === 0 ? [run("tasks", tones.muted)] : [],
					text: [run(task.name.padEnd(16), index === 0 ? tones.text : tones.soft), run(task.goal, tones.muted)],
					figure: [run(`${Math.round(task.done * counted)} of ${task.of}`, tones.soft)],
					time: [run(task.when.split(" ")[0]?.replace("yesterday", "1d") ?? "", tones.faint)],
				}),
			),
		);
	});
	rows.push(row(rule(view, "home:mid")));
	HOME.recent.forEach((each, index) => {
		rows.push(
			row(
				entry(view, {
					label: index === 0 ? [run("lately", tones.muted)] : [],
					text: [run(each.did, tones.muted)],
					time: [run(each.when, tones.faint)],
				}),
			),
		);
	});
	rows.push(row(rule(view, "home:end")));
	return rows;
}

function draw(view: View): Row[] {
	const { tones, session } = view;
	if (session.turns.length === 0) return home(view);
	const rows: Row[] = [];
	for (const turn of session.turns) {
		rows.push(blank(), row(rule(view, `turn:${turn.id}`, [run(turn.clock, tones.faint)])));
		wrapped([run(turn.prompt, tones.text, { bold: true })], Math.min(MEASURE, column(view))).forEach((line, index) => {
			rows.push(row(under(view, line, index === 0 ? [run("you", tones.accent, { bold: true })] : [])));
		});
		rows.push(blank());
		let before: Entry | undefined;
		for (const each of turn.entries) {
			const drawn = rowsOf(view, turn, each);
			if (drawn.length === 0) continue;
			// Entries stand line under line; only words have air around them.
			const airy = (one: Entry | undefined) => one?.kind === "say" || one?.kind === "ask";
			if (before && (airy(each) || airy(before)) && each.kind !== "end") rows.push(blank());
			else if (each.kind === "end" && before?.kind === "say") rows.push(blank());
			rows.push(...drawn);
			before = each;
		}
	}
	rows.push(blank());
	return rows;
}

function keysLine(view: View, keys: [string, string][]): Line {
	return keys.flatMap(([key, does], index) => [
		run(`${index > 0 ? "   " : ""}${key}`, view.tones.text),
		run(` ${does}`, view.tones.muted),
	]);
}

function form(view: View): Row[] {
	const { tones, session } = view;
	const asked = session.form;
	if (!asked) return [];
	const heads: Line = asked.questions.flatMap((question, at) => [
		run(at > 0 ? "   " : ""),
		run(question.name, at === asked.at ? tones.asks : tones.muted, { bold: at === asked.at }),
		run(asked.isAnswered(at) && at !== asked.at ? " ✓" : "", tones.done),
	]);
	if (asked.questions.length > 1)
		heads.push(run("   Send", asked.reviewing ? tones.asks : tones.muted, { bold: asked.reviewing }));
	const rows: Row[] = [row(rule(view, `form:${asked.at}`, heads, true, tones.asks))];
	const room = column(view);
	if (asked.reviewing) {
		rows.push(
			row(under(view, [run("Send these answers?", tones.text, { bold: true })], [run("ask", tones.asks)])),
			blank(),
		);
		for (const answer of asked.answers()) {
			const says = [...answer.picked, ...(answer.own ? [`“${answer.own}”`] : [])].join(", ") || "nothing";
			rows.push(row(under(view, [run(answer.name.padEnd(14), tones.muted), run(says, tones.text)])));
			for (const note of answer.notes)
				rows.push(row(under(view, [run(" ".repeat(14)), run(`“${note.says}”`, tones.soft)])));
		}
		rows.push(blank());
		["Send", "Change an answer"].forEach((label, index) => {
			const here = asked.row === index;
			rows.push(
				row(
					under(view, [
						run(here ? "❯ " : "  ", tones.asks),
						run(`${index + 1}. `, here ? tones.asks : tones.faint),
						run(label, here ? tones.text : tones.soft, { bold: here }),
					]),
					() => view.take(index),
				),
			);
		});
	} else {
		const question = asked.question;
		if (!question) return rows;
		wrapped([run(question.asks, tones.text, { bold: true })], room).forEach((line, index) => {
			rows.push(row(under(view, line, index === 0 ? [run("ask", tones.asks)] : [])));
		});
		rows.push(blank());
		if (question.edit) {
			for (const line of diffRows(view, question.edit.diff, room)) rows.push(row(under(view, line)));
			rows.push(blank());
		}
		const first = Math.min(
			28,
			Math.max(...question.options.map((option) => option.label.length)) + (question.several ? 4 : 2),
		);
		question.options.forEach((option, index) => {
			const here = asked.row === index;
			const picked = asked.picked[asked.at]?.has(index) === true;
			const box = question.several ? [run(picked ? "■ " : "□ ", picked ? tones.done : tones.faint)] : [];
			const about = wrapped([run(option.about, here ? tones.soft : tones.muted)], Math.max(20, room - first - 20));
			const lead: Line = [
				run(here ? "❯ " : "  ", tones.asks),
				run(`${index + 1}. `, here ? tones.asks : tones.faint),
				...filled([...box, run(option.label, here ? tones.text : tones.soft, { bold: here })], first),
			];
			about.forEach((line, part) => {
				const left: Line = part === 0 ? [...lead, run(" "), ...line] : [run(" ".repeat(first + 6)), ...line];
				const right: Line = part === 0 && option.recommended ? [run("recommended", tones.faint)] : [];
				rows.push(row(under(view, spread(left, right, room)), () => view.take(index)));
			});
			const note = asked.note(index);
			if (asked.writing?.what === "note" && here)
				rows.push(
					row(
						under(view, [
							run(" ".repeat(first + 6)),
							run("“", tones.accent),
							...view.typed(Math.min(56, room - first - 10)),
						]),
					),
				);
			else if (note) rows.push(row(under(view, [run(" ".repeat(first + 6)), run(`“${note}”`, tones.accent)])));
		});
		const last = question.options.length;
		const here = asked.row === last;
		const own = asked.own[asked.at];
		rows.push(
			row(
				under(view, [
					run(here ? "❯ " : "  ", tones.asks),
					run(`${last + 1}. `, here ? tones.asks : tones.faint),
					...(asked.writing?.what === "own"
						? view.typed(room - 8)
						: [
								run(own ? `“${own}”` : (question.own ?? "Something else…"), here ? tones.text : tones.muted, {
									bold: here,
								}),
							]),
				]),
				() => view.take(last),
			),
		);
		if (question.options.some((option) => option.sample)) {
			const sample = question.options[asked.row]?.sample ?? [];
			rows.push(blank());
			for (let at = 0; at < 2; at++)
				rows.push(
					row(
						under(view, sample[at] ? code(sample[at] ?? "", tones) : [], at === 0 ? [run("as code", tones.faint)] : []),
					),
				);
		}
	}
	const keys: [string, string][] = asked.writing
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
					...(asked.question?.several
						? ([
								["space", "tick"],
								["↵", "go on"],
							] as [string, string][])
						: ([["↵", "pick"]] as [string, string][])),
					["⇥", "note"],
					["esc", asked.at > 0 ? "back" : "stop"],
					["", "or just type"],
				];
	rows.push(row(rule(view, "form:end")), row(under(view, keysLine(view, keys))));
	return rows;
}

function composer(view: View): Row[] {
	const { tones, session, now } = view;
	const rows: Row[] = [];
	const { menu, picker } = view;
	const wide = page(view);
	if (picker) {
		rows.push(row(rule(view, "picker", [run("model", tones.text, { bold: true })], true, tones.accent)));
		const cells = (one: Line, two: Line, three: Line, four: Line): Line => [
			...filled(one, 24),
			...filled(two, 14),
			...filled(three, 12),
			...four,
		];
		rows.push(
			row(
				under(
					view,
					cells(
						[run("  model", tones.faint)],
						[run("account", tones.faint)],
						[run("used", tones.faint)],
						[run("resets in", tones.faint)],
					),
				),
			),
		);
		picker.items.forEach((model, index) => {
			const here = index === picker.at;
			rows.push(
				row(
					under(
						view,
						cells(
							[run(here ? "❯ " : "  ", tones.accent), run(model.name, here ? tones.text : tones.soft, { bold: here })],
							[run(model.account, here ? tones.soft : tones.muted)],
							[run(`${Math.round(model.used * 100)}%`, model.used > 0.85 ? tones.failed : tones.soft)],
							[run(model.resets.padEnd(12), tones.muted), run(model.note ?? "", tones.faint)],
						),
					),
					() => view.choose(index),
				),
			);
		});
		rows.push(
			row(rule(view, "picker:end")),
			row(
				under(
					view,
					keysLine(view, [
						["↑↓", "choose"],
						["↵", "take it"],
						["esc", "leave it"],
					]),
				),
			),
		);
		return rows;
	}
	const live = session.live;
	const since = session.time - (session.turn?.start ?? 0);
	const end: Line = session.working ? [run(lasted(since), tones.works), run("  esc stops", tones.faint)] : [];
	const line = rule(view, "composer", end);
	if (session.working && live) {
		// The carriage goes along the rule in steps, as on a typewriter.
		const room = wide - width(end) - 3;
		const at = (Math.floor(now / 70) * 2) % Math.max(1, room - 10);
		line.splice(
			1,
			1,
			run("─".repeat(at), tones.line),
			run("━".repeat(10), tones.works),
			run("─".repeat(Math.max(0, room - at - 10)), tones.line),
		);
	}
	rows.push(row(line));
	if (menu) {
		menu.items.forEach((command, index) => {
			const here = index === menu.at;
			rows.push(
				row([
					run(here ? "▸ " : "  ", tones.accent),
					run(`/${command.name}`.padEnd(LABEL + 2), here ? tones.text : tones.soft, { bold: here }),
					run(command.does, here ? tones.soft : tones.muted),
				]),
			);
		});
		rows.push(row(rule(view, "menu")));
	}
	const label = [run("you", session.working ? tones.muted : tones.accent, { bold: true })];
	if (view.hint !== undefined)
		rows.push(
			row(
				under(
					view,
					[
						run(view.hint.slice(0, 1), tones.ground, { bg: tones.soft }),
						run(view.hint.slice(1), tones.faint),
						run("  ↵", tones.muted),
					],
					label,
				),
			),
		);
	else
		view.input(column(view)).forEach((each, index) => {
			rows.push(row(under(view, each, index === 0 ? label : [])));
		});
	return rows;
}

function dock(view: View): Row[] {
	const { tones, session, motion, now } = view;
	const rows: Row[] = [];
	for (const text of view.queued) rows.push(row(under(view, [run(text, tones.muted)], [run("next", tones.muted)])));
	const { toast } = session;
	if (toast) {
		if (now - toast.at > 9000) session.toast = undefined;
		else rows.push(row(under(view, [run(toast.text, tones.text)], [run(toast.from, tones.asks, { bold: true })])));
	}
	rows.push(...(session.form ? form(view) : composer(view)));
	if (!session.form) for (const name of ["form:0", "form:1", "form:2", "form:end"]) motion.forget(`rule:${name}`);
	if (!view.picker) motion.forget("rule:picker");
	if (!view.menu) motion.forget("rule:menu");
	const pair = (name: string, value: string): Line => [run(`   ${name} `, tones.faint), run(value, tones.soft)];
	const { plan } = session;
	const chosen = MODELS[view.model];
	const counted = motion.settled("fuel", "fuel", 700, true);
	const left = [
		{ line: [run("  "), ...filled([run(HOME.project, tones.muted)], LABEL)], rank: 0 },
		{ line: [run(HOME.branch, tones.soft)], rank: 1 },
		{ line: plan ? pair("task", `${plan.done} of ${plan.steps.length}`) : [], rank: 4 },
	];
	const right = [
		{ line: [run(chosen?.name ?? "", tones.soft)], rank: 2 },
		{ line: [run(` ${chosen?.account} high`, tones.muted)], rank: 5 },
		{ line: pair("context", `${Math.round(session.context * 100)}%`), rank: 3 },
		{ line: pair("5h", `${Math.round(26 * counted)}%`), rank: 6 },
		{ line: pair("week", `${Math.round(14 * counted)}%`), rank: 7 },
	];
	rows.push(row(rule(view, "foot")), row(between(left, right, page(view) + 2)));
	return rows;
}

function sheet(view: View): Row[] {
	const { tones, now } = view;
	const rows: Row[] = [blank(), row(rule(view, "sheet", [run("a design language", tones.faint)]))];
	const room = Math.min(MEASURE, column(view));
	const note = (name: string, text: string, ink = tones.soft) =>
		wrapped(words(text, ink, tones), room).forEach((line, index) => {
			rows.push(row(under(view, line, index === 0 ? [run(name, tones.muted)] : [])));
		});
	rows.push(row(under(view, [run("Ledger", tones.text, { bold: true })], [run("name", tones.accent)])));
	note(
		"idea",
		"Order comes from line. Every step is an entry, and its name, its figure and its time always stand in the same place, so a turn reads down like a page of accounts.",
	);
	rows.push(blank());
	note(
		"holds to",
		"Two columns for words, two for numbers. The first says who or what, the second says it; figures and times line up at the right.",
	);
	note("", "The weight of a line is its importance. A hairline sets apart, a heavy line is where you are needed.");
	note("", "One accent. Color marks who speaks, what is live and what failed, never decoration.");
	note("", "Nothing glows. A running entry counts its time, and its last words run by on one line, as on a tape.");
	rows.push(row(rule(view, "sheet:1")));
	rows.push(
		row(
			entry(view, {
				label: [run("read", tones.muted)],
				text: [run("An entry: what it was about", tones.soft)],
				figure: [run("its figure", tones.muted)],
				time: [run("time", tones.faint)],
			}),
		),
		row(
			entry(view, {
				label: [run("run", tones.works)],
				text: [run("One at work, with a mark in the margin", tones.text)],
				time: [run(lasted((now % 9000) + 100), tones.works)],
				margin: [run("▸", tones.works)],
			}),
		),
		row(
			entry(view, {
				label: [run("run", tones.failed)],
				text: [run("One that failed keeps its last words", tones.soft)],
				figure: [run("exit 2", tones.failed)],
				time: [run("2.7s", tones.faint)],
			}),
		),
	);
	rows.push(row(rule(view, "sheet:2")));
	rows.push(
		row(
			entry(view, {
				label: [run("total", tones.text, { bold: true })],
				text: [run("Under a rule, what the turn came to", tones.soft)],
				figure: [run("+16", tones.done, { bold: true }), run(" −3", tones.failed, { bold: true })],
				time: [run("27s", tones.text, { bold: true })],
			}),
		),
		blank(),
	);
	note(
		"thinking",
		"An outline that grows while it is thought: a line for each note with its time, and below them what is being written. It folds to one entry; ⌃T opens the notes in full.",
	);
	note(
		"changes",
		"Two accounts beside each other where there is room for them, what was and what is, and one below the other where there is not.",
	);
	note(
		"asking",
		"A table under a heavy amber line, one answer a row, so answers can be compared as they stand under each other.",
	);
	note("the box", "The next entry, waiting to be written: your name, then what you type, in the same columns.");
	rows.push(blank());
	note(
		"motion",
		"Rules draw themselves in 0.34 s, figures count to where they are in 0.5 s, and a carriage steps along the rule while the agent works.",
	);
	note(
		"costs",
		"The first column takes 9 cells from every line of prose, and in a pane under 80 columns the figures leave little room for long paths.",
		tones.muted,
	);
	rows.push(row(rule(view, "sheet:3")), blank());
	return rows;
}

export const ledger: Look = { name: "Ledger", idea: "order by line", page: draw, dock, sheet };
