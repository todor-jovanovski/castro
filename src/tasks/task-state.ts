// A task's state (CONTEXT.md, "Task state"): its goal, its plan as a checklist, the decisions made and why, open
// questions and key files, and once it is finished its outcome, each a section of the task's Markdown file. The agent
// writes it one whole section at a time, so each section is kept as written; sections you add in the editor are kept
// too, after Castro's own.

/** The sections Castro knows, by the names the agent's tool uses for them. */
export const SECTIONS = ["goal", "plan", "decisions", "questions", "files", "outcome"] as const;
export type SectionName = (typeof SECTIONS)[number];

/** Each section's heading in the file. */
export const HEADINGS: Record<SectionName, string> = {
	goal: "Goal",
	plan: "Plan",
	decisions: "Decisions",
	questions: "Open questions",
	files: "Key files",
	outcome: "Outcome",
};

/** Other headings you may give a section, read as Castro's own. */
const ALIASES: Record<string, SectionName> = {
	goal: "goal",
	plan: "plan",
	decisions: "decisions",
	"open questions": "questions",
	questions: "questions",
	"key files": "files",
	files: "files",
	outcome: "outcome",
};

export interface TaskState {
	sections: Partial<Record<SectionName, string>>;
	/** Text above the first section, as you may write in the editor. */
	preface?: string;
	/** Sections Castro does not know, kept as you wrote them. */
	extra: { heading: string; text: string }[];
}

/** About how many tokens a task state may take, since it loads into every session of its task. */
export const STATE_TOKEN_CAP = 2000;

export function emptyState(): TaskState {
	return { sections: {}, extra: [] };
}

/** A task's state from the Markdown below its header, leaving out its title, which Castro writes from its name. */
export function parseState(body: string): TaskState {
	const state = emptyState();
	const preface: string[] = [];
	let current: { heading: string; lines: string[] } | undefined;
	const close = () => {
		if (!current) return;
		const text = trimBlank(current.lines.join("\n"));
		const known = ALIASES[current.heading.toLowerCase()];
		if (known && state.sections[known] === undefined) {
			if (text) state.sections[known] = text;
		} else state.extra.push({ heading: current.heading, text });
		current = undefined;
	};
	for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
		const heading = /^##\s+(.+?)\s*#*\s*$/.exec(line);
		if (heading?.[1]) {
			close();
			current = { heading: heading[1], lines: [] };
		} else if (current) current.lines.push(line);
		else if (!/^#\s/.test(line)) preface.push(line);
	}
	close();
	const kept = trimBlank(preface.join("\n"));
	if (kept) state.preface = kept;
	return state;
}

function trimBlank(text: string): string {
	return text.replace(/^\s*\n/, "").replace(/\s+$/, "");
}

/** The Markdown of a task's state under its title, with every section of Castro's own, empty or not, to write in. */
export function renderStateFile(name: string, state: TaskState): string {
	const parts = [`# ${name}`];
	if (state.preface) parts.push(state.preface);
	for (const section of SECTIONS) {
		const text = state.sections[section];
		if (section === "outcome" && !text) continue;
		parts.push(text ? `## ${HEADINGS[section]}\n\n${text}` : `## ${HEADINGS[section]}`);
	}
	for (const { heading, text } of state.extra) parts.push(text ? `## ${heading}\n\n${text}` : `## ${heading}`);
	return `${parts.join("\n\n")}\n`;
}

/** A task's state as the agent reads it: only the sections that have something in them. */
export function renderStateForAgent(state: TaskState): string {
	const parts: string[] = [];
	if (state.preface) parts.push(state.preface);
	for (const section of SECTIONS) {
		const text = state.sections[section];
		if (text) parts.push(`## ${HEADINGS[section]}\n${text}`);
	}
	for (const { heading, text } of state.extra) if (text) parts.push(`## ${heading}\n${text}`);
	return parts.join("\n\n");
}

export interface Progress {
	done: number;
	total: number;
}

const CHECKLIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]/;

/** How many steps of the plan's checklist are ticked. */
export function progressOf(state: TaskState): Progress {
	let done = 0;
	let total = 0;
	for (const line of (state.sections.plan ?? "").split("\n")) {
		const item = CHECKLIST_ITEM.exec(line);
		if (!item) continue;
		total++;
		if (item[1] !== " ") done++;
	}
	return { done, total };
}

/** A rough count of tokens, as pi estimates them: four characters each. */
export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

/** About how many tokens the state takes as the agent reads it. */
export function stateTokens(state: TaskState): number {
	return estimateTokens(renderStateForAgent(state));
}

/** The state with some sections replaced; an empty text clears a section. */
export function withSections(state: TaskState, changes: Partial<Record<SectionName, string>>): TaskState {
	const sections = { ...state.sections };
	for (const [name, text] of Object.entries(changes) as [SectionName, string | undefined][]) {
		if (text === undefined) continue;
		const trimmed = trimBlank(text);
		if (trimmed) sections[name] = trimmed;
		else delete sections[name];
	}
	return { ...state, sections };
}

/** One part of a state: the text above its sections, or one section, Castro's own or one you added. */
export interface StatePart {
	key: string;
	/** Its heading, or none for the text above the sections. */
	heading?: string;
	text: string;
}

export function stateParts(state: TaskState): StatePart[] {
	return [
		...(state.preface ? [{ key: "preface", text: state.preface }] : []),
		...SECTIONS.map((name) => ({ key: name, heading: HEADINGS[name], text: state.sections[name] ?? "" })),
		...state.extra.map(({ heading, text }) => ({ key: `extra:${heading}`, heading, text })),
	];
}

/** The parts whose text differs between two states, as they are in the later one, empty where one went. */
export function changedParts(before: TaskState, after: TaskState): StatePart[] {
	const was = new Map(stateParts(before).map((part) => [part.key, part]));
	const now = new Map(stateParts(after).map((part) => [part.key, part]));
	const changed: StatePart[] = [];
	for (const key of new Set([...was.keys(), ...now.keys()])) {
		const earlier = was.get(key);
		const later = now.get(key);
		if ((earlier?.text ?? "") !== (later?.text ?? "")) changed.push(later ?? { ...(earlier as StatePart), text: "" });
	}
	return changed;
}

/** The headings of the parts that differ between two states. */
export function changedSections(before: TaskState, after: TaskState): string[] {
	return changedParts(before, after).map((part) => part.heading ?? "the text above the sections");
}

/** The goal as one line, for lists. */
export function goalLine(state: TaskState): string {
	return (state.sections.goal ?? "").replace(/\s+/g, " ").trim();
}
