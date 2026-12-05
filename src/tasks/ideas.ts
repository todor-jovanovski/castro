// Ideas (CONTEXT.md, "Idea"; the spec's "Ideas"): what you might do in a project, written down as it came to you, one
// Markdown file each in the project's folder, ideas/<id>.md, or for a general idea, which belongs to no project, in
// ~/.castro/ideas. Each has its title and text under a header Castro keeps: whether it is open, taken up or done, when
// it was added and from which session, and the tasks that took it up. Only you mark one done or delete it.
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";
import { headerList, headerText, parseFrontMatter, writeFrontMatter } from "./front-matter.ts";
import { withLock } from "./lock.ts";

export type IdeaStatus = "open" | "taken" | "done";

export interface Idea {
	/** Its file's name without .md, prefixed general/ for a general idea. */
	id: string;
	/** The folder it is kept in. */
	dir: string;
	general: boolean;
	title: string;
	text: string;
	status: IdeaStatus;
	added: number;
	session?: string;
	/** The tasks that took it up, by name. */
	tasks: string[];
}

const GENERAL = "general/";
const MAX_TITLE = 80;
/** How long an idea left empty in the editor is kept, in case you are still writing it. */
const EMPTY_KEPT_MS = 24 * 60 * 60 * 1000;

export function ideasDir(project: string): string {
	return join(project, "ideas");
}

export function generalIdeasDir(home: string = homedir()): string {
	return join(home, ".castro", "ideas");
}

function fileOf(dir: string, id: string): string {
	return join(dir, `${id.startsWith(GENERAL) ? id.slice(GENERAL.length) : id}.md`);
}

export function ideaFile(idea: Pick<Idea, "dir" | "id">): string {
	return fileOf(idea.dir, idea.id);
}

/** An idea's title and text from what you typed: its first line, cut at a word if long, and the whole of it. */
export function splitIdea(typed: string): { title: string; text: string } {
	const trimmed = typed.trim();
	const [first = "", ...rest] = trimmed.split("\n");
	const line = first.trim();
	if (line.length <= MAX_TITLE) return { title: line, text: rest.join("\n").trim() };
	const sentence = /^(.{20,}?[.!?])\s/.exec(line)?.[1];
	if (sentence && sentence.length <= MAX_TITLE) return { title: sentence, text: trimmed };
	const cut = line.slice(0, MAX_TITLE).replace(/\s+\S*$/, "");
	return { title: `${cut}…`, text: trimmed };
}

function slugOf(title: string): string {
	const slug = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
	return slug || "idea";
}

function render(idea: Idea): string {
	const header = {
		status: idea.status,
		added: new Date(idea.added).toISOString(),
		session: idea.session ?? "",
		tasks: idea.tasks,
	};
	const body = [`# ${idea.title}`, idea.text].filter(Boolean).join("\n\n");
	return writeFrontMatter(header, `${body}\n`);
}

function parse(dir: string, file: string, general: boolean): Idea | undefined {
	let text: string;
	try {
		text = readFileSync(join(dir, file), "utf8");
	} catch {
		return undefined;
	}
	const { header, body } = parseFrontMatter(text);
	const lines = body.trim().split("\n");
	const heading = /^#(?:\s+(.*))?$/.exec(lines[0] ?? "");
	const title = (heading ? (heading[1] ?? "") : (lines[0] ?? "")).trim();
	const status = headerText(header, "status");
	const added = Date.parse(headerText(header, "added") ?? "");
	return {
		id: `${general ? GENERAL : ""}${file.slice(0, -".md".length)}`,
		dir,
		general,
		title,
		text: lines.slice(1).join("\n").trim(),
		status: status === "taken" || status === "done" ? status : "open",
		added: Number.isNaN(added) ? 0 : added,
		session: headerText(header, "session"),
		tasks: headerList(header, "tasks"),
	};
}

/**
 * The ideas kept in a folder, the latest first, leaving out one still empty, as one you are writing in the editor,
 * and removing one left empty for a day.
 */
export function listIdeas(dir: string, general = false, now: number = Date.now()): Idea[] {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	const ideas: Idea[] = [];
	for (const entry of entries) {
		if (!entry.endsWith(".md") || entry.startsWith(".")) continue;
		const idea = parse(dir, entry, general);
		if (!idea) continue;
		if (idea.title || idea.text) ideas.push(idea);
		else if (now - modified(join(dir, entry)) > EMPTY_KEPT_MS) rmSync(join(dir, entry), { force: true });
	}
	return ideas.sort((a, b) => b.added - a.added);
}

function modified(path: string): number {
	try {
		return statSync(path).mtimeMs;
	} catch {
		return 0;
	}
}

/** A project's open ideas, then the general ones, which belong to no project. */
export function openIdeas(project: string | undefined, home: string = homedir()): Idea[] {
	const own = project ? listIdeas(ideasDir(project)) : [];
	return [...own, ...listIdeas(generalIdeasDir(home), true)].filter((idea) => idea.status === "open");
}

export function openIdeaCount(project: string): number {
	return listIdeas(ideasDir(project)).filter((idea) => idea.status === "open").length;
}

/** An idea by its id, among the project's and the general ones. */
export function findIdea(project: string | undefined, id: string, home: string = homedir()): Idea | undefined {
	const general = id.startsWith(GENERAL);
	const dir = general ? generalIdeasDir(home) : project && ideasDir(project);
	if (!dir) return undefined;
	const name = general ? id.slice(GENERAL.length) : id;
	if (!/^[a-z0-9-]+$/.test(name)) return undefined;
	return parse(dir, `${name}.md`, general);
}

/** A file name for a new idea in a folder, from its title, that no idea there has. */
function freeName(dir: string, title: string): string {
	const slug = slugOf(title);
	for (let n = 1; ; n++) {
		const name = n === 1 ? slug : `${slug}-${n}`;
		if (!existsSync(join(dir, `${name}.md`))) return name;
	}
}

export interface NewIdea {
	title: string;
	text: string;
	session?: string;
}

export async function addIdea(dir: string, general: boolean, added: NewIdea, now: number = Date.now()): Promise<Idea> {
	const title = added.title.trim();
	if (!title && !added.text.trim()) throw new Error("An idea needs a title or some text");
	return await withLock(dir, () => {
		const name = freeName(dir, title || added.text);
		const idea: Idea = {
			id: `${general ? GENERAL : ""}${name}`,
			dir,
			general,
			title,
			text: added.text.trim(),
			status: "open",
			added: now,
			session: added.session,
			tasks: [],
		};
		writeFileAtomically(ideaFile(idea), render(idea));
		return idea;
	});
}

/** A new idea's file with nothing in it yet, to write in the editor; listed once it has a title or text. */
export async function blankIdea(dir: string, general: boolean, now: number = Date.now()): Promise<Idea> {
	return await withLock(dir, () => {
		const name = freeName(dir, `idea-${new Date(now).toISOString().slice(0, 10)}`);
		const idea: Idea = {
			id: `${general ? GENERAL : ""}${name}`,
			dir,
			general,
			title: "",
			text: "",
			status: "open",
			added: now,
			tasks: [],
		};
		writeFileAtomically(
			ideaFile(idea),
			writeFrontMatter({ status: "open", added: new Date(now).toISOString() }, "# \n"),
		);
		return idea;
	});
}

/** Changes an idea under its folder's lock, reading it afresh first. */
export async function changeIdea(idea: Idea, change: (idea: Idea) => Idea): Promise<Idea | undefined> {
	return await withLock(idea.dir, () => {
		const file = ideaFile(idea).slice(idea.dir.length + 1);
		const current = parse(idea.dir, file, idea.general);
		if (!current) return undefined;
		const changed = change(current);
		writeFileAtomically(ideaFile(changed), render(changed));
		return changed;
	});
}

export async function deleteIdea(idea: Idea): Promise<void> {
	await withLock(idea.dir, () => rmSync(ideaFile(idea), { force: true }));
}

/**
 * Takes an idea up for a task: a general one moves into the task's project, which it now belongs to. Returns the idea
 * as it is kept now.
 */
export async function takeUpIdea(idea: Idea, project: string, task: string): Promise<Idea | undefined> {
	const taken = (current: Idea): Idea => ({
		...current,
		status: current.status === "done" ? "done" : "taken",
		tasks: current.tasks.includes(task) ? current.tasks : [...current.tasks, task],
	});
	if (!idea.general) return await changeIdea(idea, taken);
	const target = ideasDir(project);
	return await withLock(idea.dir, async () => {
		const current = parse(idea.dir, ideaFile(idea).slice(idea.dir.length + 1), true);
		if (!current) return undefined;
		return await withLock(target, () => {
			const name = freeName(target, current.title || current.text);
			const moved: Idea = taken({ ...current, id: name, dir: target, general: false });
			writeFileAtomically(ideaFile(moved), render(moved));
			rmSync(ideaFile(current), { force: true });
			return moved;
		});
	});
}

/** Follows a task's rename in the ideas that name it. */
export async function renameTaskInIdeas(project: string, from: string, to: string): Promise<void> {
	for (const idea of listIdeas(ideasDir(project))) {
		if (!idea.tasks.includes(from)) continue;
		await changeIdea(idea, (current) => ({
			...current,
			tasks: current.tasks.map((task) => (task === from ? to : task)),
		}));
	}
}
