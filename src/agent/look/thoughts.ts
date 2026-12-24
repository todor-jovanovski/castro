// How long the agent's thoughts took, and each note in them. pi keeps what the model thought but not when, so Castro
// notes the time as a thought is written, and keeps it in the session with the turn's end, by the message it is in.
import type { AssistantMessage } from "./pi-screen.ts";

/** A note of a thought: a paragraph, with the title before it if the model gave it one. */
export interface Note {
	title: string;
	/** Whether the model named it so, or it is the paragraph's first sentence. */
	named: boolean;
	text: string;
	/** Where it begins in the thought's text. */
	from: number;
}

/** The notes of a thought. */
export function notesOf(text: string): Note[] {
	const notes: Note[] = [];
	let at = 0;
	let named: { title: string; from: number } | undefined;
	let fence = false;
	for (const paragraph of text.split("\n\n")) {
		const from = at;
		at += paragraph.length + 2;
		const last = notes.at(-1);
		const wasFence = fence;
		if ((paragraph.match(/^ {0,3}(?:```|~~~)/gm)?.length ?? 0) % 2 === 1) fence = !fence;
		// Code and lists that go on after an empty line belong to the note they are in.
		if (last && !named && (wasFence || /^\s*(?:[-*+] |\d+[.)] |\||```|~~~| {2,}\S)/.test(paragraph))) {
			last.text += `\n\n${paragraph}`;
			continue;
		}
		if (!paragraph.trim()) continue;
		const title = /^\s*(?:\*\*(.+?)\*\*|#{1,6} +(.+))[ \t]*(?:\n|$)/.exec(paragraph);
		const rest = title ? paragraph.slice(title[0].length) : paragraph;
		if (title) named = { title: (title[1] ?? title[2] ?? "").replace(/[*`]/g, ""), from };
		if (!rest.trim()) {
			notes.push({ title: named?.title ?? "", named: true, text: "", from });
			// What follows a title on a line of its own is what it names.
			continue;
		}
		const before = notes.at(-1);
		if (named && before?.named && before.text === "" && before.title === named.title) {
			before.text = rest;
			named = undefined;
			continue;
		}
		const sentence = /^.*?[.:?!](?=\s|$)/.exec(rest.trim().replace(/[`*]/g, ""))?.[0] ?? rest.trim();
		notes.push({
			title: named?.title ?? (sentence.split("\n")[0] ?? "").replace(/[.:]$/, ""),
			named: named !== undefined,
			text: rest,
			from: named?.from ?? from,
		});
		named = undefined;
	}
	return notes;
}

/** What a message is made of, as it is shown: thoughts beside each other are one. */
export type Block = { kind: "thought"; text: string; run: number } | { kind: "say"; text: string } | { kind: "call" };

export function blocksOf(message: AssistantMessage): Block[] {
	const blocks: Block[] = [];
	let run = 0;
	let isThinking = false;
	for (const content of message.content) {
		if (content.type === "thinking") {
			const text = content.thinking.trim();
			const last = blocks.at(-1);
			if (isThinking && last?.kind === "thought") last.text = [last.text, text].filter(Boolean).join("\n\n");
			else blocks.push({ kind: "thought", text, run: run++ });
			isThinking = true;
			continue;
		}
		isThinking = false;
		if (content.type === "text" && content.text.trim()) blocks.push({ kind: "say", text: content.text.trim() });
		else if (content.type === "toolCall") blocks.push({ kind: "call" });
	}
	// One whose text the provider keeps to itself has nothing to show, and pi numbers thoughts without it.
	const shown = blocks.filter((block) => block.kind !== "thought" || block.text !== "");
	let at = 0;
	return shown.map((block) => (block.kind === "thought" ? { ...block, run: at++ } : block));
}

interface Going {
	started: number;
	/** How long the text was at a time. */
	samples: [length: number, at: number][];
	ended?: number;
}

/** What is known of the time of a thought: each note's, in ms, and whether the last still goes on. */
export interface ThoughtTime {
	total: number;
	notes: number[];
}

/** How far apart two samples are at least. */
const SAMPLE_MS = 80;

/** The times of a turn's thoughts as the session keeps them: by the message's own time, each thought's notes in ms. */
export type KeptThoughts = Record<string, number[][]>;

export class ThoughtClock {
	readonly #now: () => number;
	/** The thoughts of the messages this process saw written, by the message's time. */
	readonly #going = new Map<number, Going[]>();
	readonly #kept = new Map<number, number[][]>();
	#fresh = new Map<number, string[]>();

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	/** Takes a message as far as it is written. */
	written(message: AssistantMessage, isWhole = false): void {
		const blocks = blocksOf(message);
		const now = this.#now();
		const known = this.#going.get(message.timestamp) ?? [];
		if (known.length === 0 && !message.content.some(({ type }) => type === "thinking")) return;
		this.#going.set(message.timestamp, known);
		// A thought that began, but whose first words are still to come.
		const last = message.content.at(-1);
		if (last?.type === "thinking" && last.thinking.trim() === "" && !isWhole)
			known[this.#begun(known)] ??= started(now);
		const texts: string[] = [];
		blocks.forEach((block, index) => {
			if (block.kind !== "thought") return;
			texts[block.run] = block.text;
			known[block.run] ??= started(now);
			const thought = known[block.run] as Going;
			const sample = thought.samples.at(-1);
			if (!sample || (block.text.length > sample[0] && now - sample[1] >= SAMPLE_MS))
				thought.samples.push([block.text.length, now]);
			if (isWhole || index < blocks.length - 1) thought.ended ??= now;
		});
		if (isWhole) this.#fresh.set(message.timestamp, texts);
	}

	/** The place of the next thought in the message being written. */
	#begun(known: Going[]): number {
		const open = known.findIndex((thought) => thought.ended === undefined);
		return open === -1 ? known.length : open;
	}

	/** How long a thought took, and each of its notes. */
	timeOf(message: number, run: number, text: string): ThoughtTime | undefined {
		const kept = this.#kept.get(message)?.[run];
		if (kept) return { total: kept.reduce((sum, ms) => sum + ms, 0), notes: kept };
		const thought = this.#going.get(message)?.[run];
		if (!thought) return undefined;
		const end = thought.ended ?? this.#now();
		const notes = notesOf(text);
		const reached = (length: number) => thought.samples.find((sample) => sample[0] > length)?.[1] ?? end;
		const starts = notes.map((note, index) => (index === 0 ? thought.started : reached(note.from)));
		const times = starts.map((start, index) => Math.max(0, (starts[index + 1] ?? end) - start));
		return { total: end - thought.started, notes: times };
	}

	/** What the thoughts since the last time took, to keep in the session. */
	take(): KeptThoughts {
		const kept: KeptThoughts = {};
		for (const [message, texts] of this.#fresh) {
			const times = texts.map((text, run) => this.timeOf(message, run, text)?.notes.map(Math.round) ?? []);
			if (times.length > 0) kept[message] = times;
		}
		this.#fresh = new Map();
		return kept;
	}

	/** Takes what a session kept. */
	keep(kept: KeptThoughts): void {
		for (const [message, times] of Object.entries(kept)) this.#kept.set(Number(message), times);
	}

	forget(): void {
		this.#going.clear();
		this.#kept.clear();
		this.#fresh.clear();
	}
}

const started = (now: number): Going => ({ started: now, samples: [] });

/** A length of time as people write it. */
export function lasted(ms: number): string {
	if (ms < 9950) return `${(ms / 1000).toFixed(1)}s`;
	if (ms < 59_500) return `${Math.round(ms / 1000)}s`;
	const seconds = Math.round(ms / 1000);
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
	return `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
}
