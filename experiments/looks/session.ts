// The session every look shows: turns made of thoughts, words, steps and questions, played on a clock of its own by a
// scene (scenes.ts), so that switching looks in the middle of it changes nothing but how it is drawn.
import { type Answer, Form, type Question } from "./form.ts";

export interface Diff {
	kind: " " | "+" | "-";
	number?: number;
	text: string;
}

export type Tool = "read" | "search" | "edit" | "write" | "run";

export interface Thought {
	kind: "thought";
	id: number;
	text: string;
	shown: number;
	start: number;
	ms: number;
	end?: number;
}

export interface Saying {
	kind: "say";
	id: number;
	text: string;
	shown: number;
	start: number;
	end?: number;
}

export interface Step {
	kind: "step";
	id: number;
	tool: Tool;
	target: string;
	start: number;
	end?: number;
	failed?: boolean;
	/** What came of it in a few words, as 14 lines. */
	figure?: string;
	added?: number;
	removed?: number;
	output: string[];
	shown: number;
	diff?: Diff[];
	/** The lines of a file it read or wrote. */
	content?: string[];
}

export interface Asking {
	kind: "ask";
	id: number;
	questions: readonly Question[];
	answers?: Answer[];
	start: number;
	end?: number;
}

export interface Ending {
	kind: "end";
	id: number;
	ms: number;
	steps: number;
	files: number;
	added: number;
	removed: number;
	tokens: number;
	stopped?: boolean;
}

export type Entry = Thought | Saying | Step | Asking | Ending;

export interface Turn {
	id: number;
	prompt: string;
	start: number;
	clock: string;
	entries: Entry[];
}

export interface StepPlan {
	tool: Tool;
	target: string;
	ms: number;
	failed?: boolean;
	figure?: string;
	output?: string[];
	diff?: Diff[];
	content?: string[];
}

export type Scene = (director: Director, prompt: string) => Promise<void>;

class Stopped extends Error {}

const LETTERS_PER_MS = 0.26;
/** How much faster time goes while you skip to what comes next. */
const HURRY = 45;

export class Session {
	turns: Turn[] = [];
	time = 0;
	form: Form | undefined;
	plan: { name: string; steps: string[]; done: number } | undefined;
	/** Something from elsewhere that asks for a look. */
	toast: { text: string; from: string; at: number } | undefined;
	tokens = 0;
	context = 0.12;
	readonly #scenes: Scene[];
	readonly #aside: (prompt: string) => Scene | undefined;
	/** How many of its scenes have begun. */
	played = 0;
	#next = 1;
	#run = 0;
	#hurried = false;
	#waiting: { until: number; go: () => void; run: number }[] = [];

	/** Its scenes follow each other, message by message, but for one that `aside` has a scene of its own for. */
	constructor(scenes: Scene[], aside: (prompt: string) => Scene | undefined) {
		this.#scenes = scenes;
		this.#aside = aside;
	}

	get turn(): Turn | undefined {
		return this.turns.at(-1);
	}

	get working(): boolean {
		return this.turn !== undefined && this.turn.entries.at(-1)?.kind !== "end";
	}

	/** What goes on right now. */
	get live(): Entry | undefined {
		if (!this.working) return undefined;
		return this.turn?.entries.findLast((entry) => entry.kind !== "end" && entry.end === undefined);
	}

	id(): number {
		return this.#next++;
	}

	send(prompt: string): void {
		if (this.working) return;
		const clock = new Date().toTimeString().slice(0, 5);
		const turn: Turn = { id: this.id(), prompt, start: this.time, clock, entries: [] };
		this.turns.push(turn);
		const scene = this.#aside(prompt) ?? this.#scenes[Math.min(this.played++, this.#scenes.length - 1)];
		const run = ++this.#run;
		const director = new Director(this, turn, run);
		void scene?.(director, prompt)
			.then(() => director.end())
			.catch((error) => {
				if (!(error instanceof Stopped)) throw error;
			});
	}

	stop(): void {
		if (!this.working || !this.turn) return;
		const turn = this.turn;
		this.#run++;
		this.form = undefined;
		for (const entry of turn.entries) {
			if (entry.kind === "end" || entry.end !== undefined) continue;
			entry.end = this.time;
			// It never came to the rest of what it was about to write.
			if (entry.kind === "thought" || entry.kind === "say") entry.text = entry.text.slice(0, entry.shown);
		}
		new Director(this, turn, this.#run).end(true);
	}

	restart(): void {
		this.#run++;
		this.turns = [];
		this.form = undefined;
		this.plan = undefined;
		this.toast = undefined;
		this.tokens = 0;
		this.context = 0.12;
		this.played = 0;
		this.#waiting = [];
	}

	/** Goes on fast to whatever comes next. */
	skip(): void {
		this.#hurried = true;
	}

	/** Something begins, where hurrying ends. */
	arrived(): void {
		this.#hurried = false;
	}

	tick(ms: number): void {
		// While you are asked, the turn's time stands still.
		if (this.form) return;
		this.time += ms * (this.#hurried ? HURRY : 1);
		for (const waiting of [...this.#waiting]) {
			if (waiting.until > this.time) continue;
			this.#waiting.splice(this.#waiting.indexOf(waiting), 1);
			waiting.go();
		}
		for (const entry of this.turn?.entries ?? []) {
			if (entry.kind !== "thought" && entry.kind !== "say") continue;
			const rate = entry.kind === "thought" ? entry.text.length / entry.ms : LETTERS_PER_MS;
			entry.shown = entry.end === undefined ? (this.time - entry.start) * rate : entry.text.length;
			entry.shown = Math.min(entry.text.length, Math.floor(entry.shown));
		}
	}

	wait(ms: number, run: number): Promise<void> {
		return new Promise((resolve, reject) => {
			const go = () => (run === this.#run ? resolve() : reject(new Stopped()));
			this.#waiting.push({ until: this.time + ms, go, run });
		});
	}

	ask(questions: readonly Question[], run: number): Promise<Answer[]> {
		return new Promise((resolve, reject) => {
			this.arrived();
			this.form = new Form(questions, (answers) => {
				this.form = undefined;
				if (run !== this.#run) return reject(new Stopped());
				if (answers) return resolve(answers);
				this.stop();
				reject(new Stopped());
			});
		});
	}
}

/** What a scene has the agent do, one after the other. */
export class Director {
	readonly #session: Session;
	readonly #turn: Turn;
	readonly #run: number;

	constructor(session: Session, turn: Turn, run: number) {
		this.#session = session;
		this.#turn = turn;
		this.#run = run;
	}

	#add<T extends Entry>(entry: T): T {
		this.#session.arrived();
		this.#turn.entries.push(entry);
		return entry;
	}

	wait(ms: number): Promise<void> {
		return this.#session.wait(ms, this.#run);
	}

	plan(name: string, steps: string[], done = 0): void {
		this.#session.plan = { name, steps, done };
	}

	did(): void {
		if (this.#session.plan) this.#session.plan.done++;
	}

	toast(from: string, text: string): void {
		this.#session.toast = { from, text, at: performance.now() };
	}

	async think(text: string, ms: number): Promise<void> {
		const { time } = this.#session;
		const thought = this.#add<Thought>({
			kind: "thought",
			id: this.#session.id(),
			text,
			shown: 0,
			start: time,
			ms,
		});
		await this.wait(ms);
		thought.end = this.#session.time;
		this.#session.tokens += Math.round(text.length / 3.6);
		await this.wait(120);
	}

	async say(text: string): Promise<void> {
		const { time } = this.#session;
		const saying = this.#add<Saying>({ kind: "say", id: this.#session.id(), text, shown: 0, start: time });
		await this.wait(text.length / LETTERS_PER_MS);
		saying.end = this.#session.time;
		this.#session.tokens += Math.round(text.length / 3.6);
		await this.wait(200);
	}

	async #step(plan: StepPlan): Promise<void> {
		const count = (kind: "+" | "-") => plan.diff?.filter((line) => line.kind === kind).length ?? 0;
		const step = this.#add<Step>({
			kind: "step",
			id: this.#session.id(),
			tool: plan.tool,
			target: plan.target,
			start: this.#session.time,
			output: plan.output ?? [],
			shown: 0,
		});
		const lines = step.output.length;
		for (let line = 0; line < lines && plan.tool === "run"; line++) {
			await this.wait(plan.ms / (lines + 1));
			step.shown = line + 1;
		}
		await this.wait(plan.tool === "run" ? plan.ms / (lines + 1) : plan.ms);
		Object.assign(step, {
			end: this.#session.time,
			failed: plan.failed,
			figure: plan.figure,
			shown: lines,
			diff: plan.diff,
			content: plan.content,
			...(plan.diff ? { added: count("+"), removed: count("-") } : {}),
			...(plan.tool === "write" ? { added: plan.content?.length ?? 0, removed: 0 } : {}),
		});
		this.#session.context += 0.004;
	}

	/** Steps that go on side by side. */
	async steps(...plans: StepPlan[]): Promise<void> {
		await Promise.all(plans.map((plan) => this.#step(plan)));
		await this.wait(260);
	}

	async ask(...questions: Question[]): Promise<Answer[]> {
		const { time } = this.#session;
		const asking = this.#add<Asking>({ kind: "ask", id: this.#session.id(), questions, start: time });
		asking.answers = await this.#session.ask(questions, this.#run);
		asking.end = this.#session.time;
		await this.wait(350);
		return asking.answers;
	}

	end(stopped = false): void {
		const steps = this.#turn.entries.filter((entry) => entry.kind === "step");
		const sum = (of: (step: Step) => number) => steps.reduce((total, step) => total + of(step), 0);
		this.#add<Ending>({
			kind: "end",
			id: this.#session.id(),
			ms: this.#session.time - this.#turn.start,
			steps: steps.length,
			files: new Set(steps.filter((step) => step.added !== undefined).map((step) => step.target)).size,
			added: sum((step) => step.added ?? 0),
			removed: sum((step) => step.removed ?? 0),
			tokens: this.#session.tokens,
			...(stopped ? { stopped } : {}),
		});
	}
}

/** The parts of a thought: its paragraphs, each with the title before it if the model gave it one. */
export interface ThoughtPart {
	title: string;
	/** Whether the model named it so, or it is the paragraph's first sentence. */
	named: boolean;
	text: string;
	from: number;
	to: number;
}

export function partsOf(text: string): ThoughtPart[] {
	const parts: ThoughtPart[] = [];
	let at = 0;
	let named: { title: string; from: number } | undefined;
	for (const paragraph of text.split("\n\n")) {
		const from = at;
		at += paragraph.length + 2;
		if (!paragraph.trim()) continue;
		const title = /^\*\*(.+?)\*\*\n?/.exec(paragraph);
		const rest = title ? paragraph.slice(title[0].length) : paragraph;
		if (title?.[1]) named = { title: title[1], from };
		if (!rest.trim()) {
			parts.push({ title: named?.title ?? "", named: true, text: "", from, to: at - 2 });
			continue;
		}
		const sentence = /^.*?[.:?!](?=\s|$)/.exec(rest.replace(/`/g, ""))?.[0] ?? rest;
		parts.push({
			title: named?.title ?? sentence.replace(/[.:]$/, ""),
			named: named !== undefined,
			text: rest,
			from: named?.from ?? from,
			to: at - 2,
		});
		named = undefined;
	}
	return parts;
}

/** A length of time as people write it. */
export function lasted(ms: number): string {
	if (ms < 950) return `${(ms / 1000).toFixed(1)}s`;
	if (ms < 60_000) return ms < 9950 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;
	return `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`;
}

export function thousands(count: number): string {
	return count < 1000 ? String(count) : `${(count / 1000).toFixed(1)}k`;
}
