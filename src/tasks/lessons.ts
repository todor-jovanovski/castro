// Lessons (CONTEXT.md, "Lesson"; the spec's "Memory" and "Who writes memory"): what was learned the hard way in a
// project and is not documentation, one Markdown file each in the project's folder, lessons/<id>.md, private and shared
// by all of its workspaces. The agent only proposes them, and preferences, how you like agents to work in every
// project, as exact edits of a CLAUDE.md or AGENTS.md outside the repository; you accept, edit or reject each in
// /lessons. A proposal and the lesson it becomes are one file, whose status says which: rejecting deletes it, retiring
// keeps it as a record that never loads, and a preference leaves the folder once written into its file. Accepted
// lessons load into every session as an index of one line each, under its cap.
import { readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";
import { headerList, headerText, parseFrontMatter, writeFrontMatter } from "./front-matter.ts";
import { withLock } from "./lock.ts";
import { freeName, titleAndRest } from "./memory-files.ts";
import { estimateTokens } from "./task-state.ts";

export type LessonStatus = "proposed" | "accepted" | "retired";
export type LessonKind = "lesson" | "preference";

/** A preference's change: an exact edit of a CLAUDE.md or AGENTS.md, as the edit tool makes one. */
export interface PreferenceChange {
	file: string;
	/** Text that occurs in the file once, which the change replaces, or none to add the new text at its end. */
	old: string;
	new: string;
}

export interface Lesson {
	/** Its file's name without .md, which the index names it by. */
	id: string;
	/** The folder it is kept in. */
	dir: string;
	kind: LessonKind;
	status: LessonStatus;
	/** Its one line in the index; a preference's change, in one line. */
	title: string;
	text: string;
	/** Why it was proposed: what happened that taught it. */
	why: string;
	added: number;
	accepted?: number;
	session?: string;
	/** The id of the task whose session proposed it. */
	task?: string;
	/** The ids of the accepted lessons it merges or updates, which accepting it retires. */
	replaces: string[];
	/** A preference's change. */
	change?: PreferenceChange;
}

/** About how many tokens the index of accepted lessons may take in every session's system prompt. */
export const INDEX_TOKEN_CAP = 1500;
/** How many proposals may wait in a project, past which the agent is pointed to /lessons. */
export const MAX_WAITING = 20;
/** How long a title, a lesson's line in the index, may be. */
export const MAX_TITLE = 160;
/** How long a lesson's file name may be, since the index names each lesson by it. */
const MAX_ID = 24;

const WHY = "Why";
const REPLACE = "Replace";
const WITH = "With";

export const INDEX_HEADING =
	"Lessons learned in this project, one line each; read one's full text with the lesson tool when its line bears on your work:";

/** Why a preference cannot be written into its file as it stands now. */
export class PreferenceConflict extends Error {}

export function lessonsDir(project: string): string {
	return join(project, "lessons");
}

export function lessonFile(lesson: Pick<Lesson, "dir" | "id">): string {
	return join(lesson.dir, `${lesson.id}.md`);
}

/** Text in a fenced block whose fence no run of backticks in it closes, so it reads back exactly. */
function fenced(text: string): string {
	const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
	const fence = "`".repeat(longest + 1);
	return `${fence}\n${text}\n${fence}`;
}

/** A section's text: what its fenced block holds, exactly, or else the section trimmed, as after you edited it. */
function unfenced(lines: readonly string[]): string {
	let start = 0;
	let end = lines.length;
	while (start < end && !lines[start]?.trim()) start++;
	while (end > start && !lines[end - 1]?.trim()) end--;
	const fence = /^(`{3,}|~{3,})\s*$/.exec(lines[start] ?? "")?.[1];
	if (fence && end - start >= 2 && lines[end - 1]?.trim() === fence) return lines.slice(start + 1, end - 1).join("\n");
	return lines.slice(start, end).join("\n");
}

/** The lines below a file's title: its text, and the sections under headings of Castro's own, outside fenced blocks. */
function sectionsOf(
	rest: readonly string[],
	own: readonly string[],
): { text: string[]; sections: Map<string, string[]> } {
	const text: string[] = [];
	const sections = new Map<string, string[]>();
	let current = text;
	let fence: string | undefined;
	for (const line of rest) {
		const marks = /^(`{3,}|~{3,})/.exec(line.trim())?.[1];
		if (fence) {
			if (line.trim() === fence) fence = undefined;
		} else if (marks) fence = marks;
		else {
			const heading = /^##\s+(.*?)\s*$/.exec(line)?.[1];
			if (heading && own.includes(heading)) {
				current = [];
				sections.set(heading, current);
				continue;
			}
		}
		current.push(line);
	}
	return { text, sections };
}

function render(lesson: Lesson): string {
	const header = {
		status: lesson.status,
		kind: lesson.kind,
		added: new Date(lesson.added).toISOString(),
		accepted: lesson.accepted ? new Date(lesson.accepted).toISOString() : "",
		session: lesson.session ?? "",
		task: lesson.task ?? "",
		file: lesson.change?.file ?? "",
		replaces: lesson.replaces,
	};
	const parts = [`# ${lesson.title}`];
	if (lesson.text) parts.push(lesson.text);
	if (lesson.change) {
		if (lesson.change.old) parts.push(`## ${REPLACE}`, fenced(lesson.change.old));
		parts.push(`## ${WITH}`, fenced(lesson.change.new));
	}
	if (lesson.why) parts.push(`## ${WHY}`, lesson.why);
	return writeFrontMatter(header, `${parts.join("\n\n")}\n`);
}

function parse(dir: string, file: string): Lesson | undefined {
	let content: string;
	try {
		content = readFileSync(join(dir, file), "utf8");
	} catch {
		return undefined;
	}
	const { header, body } = parseFrontMatter(content);
	const target = headerText(header, "file");
	const kind: LessonKind = headerText(header, "kind") === "preference" && target ? "preference" : "lesson";
	const { title, rest } = titleAndRest(body);
	const { text, sections } = sectionsOf(rest, kind === "preference" ? [REPLACE, WITH, WHY] : [WHY]);
	const status = headerText(header, "status");
	const added = Date.parse(headerText(header, "added") ?? "");
	const accepted = Date.parse(headerText(header, "accepted") ?? "");
	return {
		id: file.slice(0, -".md".length),
		dir,
		kind,
		// A file of unknown status waits for review rather than loading unseen.
		status: status === "accepted" || status === "retired" ? status : "proposed",
		title,
		text: text.join("\n").trim(),
		why: (sections.get(WHY) ?? []).join("\n").trim(),
		added: Number.isNaN(added) ? 0 : added,
		accepted: Number.isNaN(accepted) ? undefined : accepted,
		session: headerText(header, "session"),
		task: headerText(header, "task"),
		replaces: headerList(header, "replaces"),
		change:
			kind === "preference" && target
				? { file: target, old: unfenced(sections.get(REPLACE) ?? []), new: unfenced(sections.get(WITH) ?? []) }
				: undefined,
	};
}

/** When a lesson last changed its place in the list: as it was accepted, or else as it was proposed. */
function since(lesson: Lesson): number {
	return lesson.accepted ?? lesson.added;
}

/** The lessons kept in a folder, whatever their status, the latest first. */
export function listLessons(dir: string): Lesson[] {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	const lessons: Lesson[] = [];
	for (const entry of entries) {
		if (!entry.endsWith(".md") || entry.startsWith(".")) continue;
		const lesson = parse(dir, entry);
		if (lesson && (lesson.title || lesson.text || lesson.change)) lessons.push(lesson);
	}
	return lessons.sort((a, b) => since(b) - since(a));
}

/** A project's proposals waiting for review, the latest first. */
export function waitingLessons(project: string): Lesson[] {
	return listLessons(lessonsDir(project)).filter((lesson) => lesson.status === "proposed");
}

/** A project's accepted lessons, the latest accepted first. */
export function acceptedLessons(project: string): Lesson[] {
	return listLessons(lessonsDir(project)).filter((lesson) => lesson.status === "accepted");
}

export function findLesson(project: string, id: string): Lesson | undefined {
	if (!/^[a-z0-9-]+$/.test(id)) return undefined;
	return parse(lessonsDir(project), `${id}.md`);
}

/** What is wrong with a title, which loads into every session as the lesson's one line in the index. */
export function titleProblem(title: string): string | undefined {
	if (!title.trim()) return "A lesson needs a title: its one line in the index";
	if (title.includes("\n")) return "A lesson's title is one line; the rest goes in its text";
	if (title.length > MAX_TITLE)
		return `A lesson's title takes at most ${MAX_TITLE} characters, as it loads into every session; the rest goes in its text`;
	return undefined;
}

export interface NewLesson {
	title: string;
	text?: string;
	why?: string;
	session?: string;
	task?: string;
	replaces?: string[];
	change?: PreferenceChange;
}

/** Writes a proposal for review: a lesson, or a preference when it has a change. */
export async function proposeLesson(dir: string, proposed: NewLesson, now: number = Date.now()): Promise<Lesson> {
	const title = proposed.title.trim();
	const problem = titleProblem(title);
	if (problem) throw new Error(problem);
	const replaces = proposed.replaces ?? [];
	if (proposed.change && replaces.length > 0) throw new Error("A preference replaces no lessons");
	return await withLock(dir, () => {
		const lessons = listLessons(dir);
		const waiting = lessons.filter((lesson) => lesson.status === "proposed").length;
		if (waiting >= MAX_WAITING)
			throw new Error(
				`${waiting} proposals wait for the user's review already, the most a project keeps; ask them to go through /lessons first`,
			);
		for (const id of replaces) {
			if (!lessons.some((lesson) => lesson.id === id && lesson.status === "accepted"))
				throw new Error(`There is no accepted lesson ${id} to replace`);
		}
		const lesson: Lesson = {
			id: freeName(dir, title, "lesson", MAX_ID),
			dir,
			kind: proposed.change ? "preference" : "lesson",
			status: "proposed",
			title,
			text: proposed.text?.trim() ?? "",
			why: proposed.why?.trim() ?? "",
			added: now,
			session: proposed.session,
			task: proposed.task,
			replaces,
			change: proposed.change,
		};
		writeFileAtomically(lessonFile(lesson), render(lesson));
		return lesson;
	});
}

/** Changes a lesson under its folder's lock, reading it afresh first. */
export async function changeLesson(lesson: Lesson, change: (lesson: Lesson) => Lesson): Promise<Lesson | undefined> {
	return await withLock(lesson.dir, () => {
		const current = parse(lesson.dir, `${lesson.id}.md`);
		if (!current) return undefined;
		const changed = change(current);
		writeFileAtomically(lessonFile(changed), render(changed));
		return changed;
	});
}

function readIfThere(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

function occurrences(text: string, part: string): number {
	let count = 0;
	for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) count++;
	return count;
}

/** Why a change cannot be made to a file's content, if it cannot. */
function conflictOf(content: string | undefined, change: PreferenceChange): string | undefined {
	if (!change.old) return undefined;
	if (content === undefined) return `${change.file} does not exist, so the text it would replace is not in it`;
	const count = occurrences(content, change.old);
	if (count === 1) return undefined;
	return count === 0
		? `${change.file} no longer holds the text it would replace`
		: `${change.file} holds the text it would replace ${count} times, so which one is unclear`;
}

/** A file's content with a preference's change made: its old text replaced, or the new text added at its end. */
export function withChange(content: string | undefined, change: PreferenceChange): string {
	const conflict = conflictOf(content, change);
	if (conflict) throw new PreferenceConflict(conflict);
	const added = change.new.replace(/\s+$/, "");
	if (!change.old) return content?.trim() ? `${content.replace(/\s+$/, "")}\n\n${added}\n` : `${added}\n`;
	return (content as string).replace(change.old, () => change.new);
}

/** Why a preference's change cannot be made to its file as the file is now, if it cannot. */
export function changeProblem(change: PreferenceChange): string | undefined {
	try {
		return conflictOf(readIfThere(change.file), change);
	} catch (error) {
		return `${change.file} cannot be read: ${(error as Error).message}`;
	}
}

export interface PreviewLine {
	kind: "context" | "removed" | "added";
	text: string;
}

/** A preference's change as a diff of whole lines, with some lines around it, or why it cannot be made now. */
export function changePreview(change: PreferenceChange, around = 2): { lines: PreviewLine[]; problem?: string } {
	let content: string | undefined;
	try {
		content = readIfThere(change.file);
	} catch (error) {
		return { lines: [], problem: `${change.file} cannot be read: ${(error as Error).message}` };
	}
	const conflict = conflictOf(content, change);
	if (conflict) return { lines: [], problem: conflict };
	const before = content === undefined ? [] : content.replace(/\n$/, "").split("\n");
	const line = (kind: PreviewLine["kind"]) => (text: string) => ({ kind, text });
	if (!change.old) {
		const shown = content?.trim() ? before.slice(-around) : [];
		return {
			lines: [...shown.map(line("context")), ...change.new.replace(/\s+$/, "").split("\n").map(line("added"))],
		};
	}
	const text = content as string;
	const at = text.indexOf(change.old);
	const first = text.slice(0, at).split("\n").length - 1;
	const last = text.slice(0, at + Math.max(1, change.old.length) - 1).split("\n").length - 1;
	const after = withChange(text, change).replace(/\n$/, "").split("\n");
	const grown = after.length - before.length;
	return {
		lines: [
			...before.slice(Math.max(0, first - around), first).map(line("context")),
			...before.slice(first, last + 1).map(line("removed")),
			...after.slice(first, last + 1 + grown).map(line("added")),
			...before.slice(last + 1, last + 1 + around).map(line("context")),
		],
	};
}

/**
 * Accepts a proposal: a lesson becomes accepted, retiring those it replaces; a preference is written into its file,
 * when the file still holds its old text once, and leaves the folder. Says what it did.
 */
export async function acceptLesson(lesson: Lesson, now: number = Date.now()): Promise<string> {
	return await withLock(lesson.dir, () => {
		const current = parse(lesson.dir, `${lesson.id}.md`);
		if (current?.status !== "proposed") throw new Error(`"${lesson.title}" no longer waits for review`);
		if (current.change) {
			const change = current.change;
			writeFileAtomically(change.file, withChange(readIfThere(change.file), change));
			rmSync(lessonFile(current), { force: true });
			return `Wrote "${current.title}" into ${change.file}`;
		}
		let retired = 0;
		for (const id of current.replaces) {
			const replaced = parse(lesson.dir, `${id}.md`);
			if (replaced?.status !== "accepted") continue;
			writeFileAtomically(lessonFile(replaced), render({ ...replaced, status: "retired" }));
			retired++;
		}
		writeFileAtomically(lessonFile(current), render({ ...current, status: "accepted", accepted: now }));
		const replacing =
			retired > 0 ? `, retiring the ${retired === 1 ? "lesson" : `${retired} lessons`} it replaces` : "";
		return `Accepted "${current.title}"${replacing}`;
	});
}

export async function rejectLesson(lesson: Lesson): Promise<void> {
	await withLock(lesson.dir, () => rmSync(lessonFile(lesson), { force: true }));
}

/** Merges accepted lessons into one new accepted lesson, their texts joined, retiring them. */
export async function mergeLessons(dir: string, lessons: readonly Lesson[], now: number = Date.now()): Promise<Lesson> {
	if (lessons.length < 2) throw new Error("Merging takes two lessons or more");
	return await withLock(dir, () => {
		const current = lessons
			.map((lesson) => parse(dir, `${lesson.id}.md`))
			.filter((lesson): lesson is Lesson => lesson?.status === "accepted");
		if (current.length < 2) throw new Error("Those lessons are no longer accepted");
		const [first] = current as [Lesson, ...Lesson[]];
		const merged: Lesson = {
			id: freeName(dir, first.title, "lesson", MAX_ID),
			dir,
			kind: "lesson",
			status: "accepted",
			title: first.title,
			text: current.map((lesson) => [lesson.title, lesson.text].filter(Boolean).join("\n\n")).join("\n\n"),
			why: `Merged in /lessons from ${current.map((lesson) => lesson.id).join(", ")}.`,
			added: now,
			accepted: now,
			replaces: current.map((lesson) => lesson.id),
		};
		writeFileAtomically(lessonFile(merged), render(merged));
		for (const lesson of current) writeFileAtomically(lessonFile(lesson), render({ ...lesson, status: "retired" }));
		return merged;
	});
}

/** A path as it is on disk, through links, for a file that may not exist yet too. */
function onDisk(path: string): string {
	try {
		return realpathSync(path);
	} catch {}
	try {
		return join(realpathSync(dirname(path)), basename(path));
	} catch {
		return resolve(path);
	}
}

function isInside(path: string, folder: string): boolean {
	return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/**
 * The files a preference may change: the CLAUDE.md or AGENTS.md files a session loaded from outside its repository,
 * and the global one in the agent's folder, which is AGENTS.md there when none was loaded. A file inside the
 * repository is project knowledge, which the agent edits itself.
 */
export function preferenceFiles(loaded: readonly string[], repository: readonly string[], agentDir: string): string[] {
	const global = onDisk(agentDir);
	const outside = loaded.filter((file) => {
		const path = onDisk(file);
		return dirname(path) === global || !repository.some((root) => isInside(path, onDisk(root)));
	});
	const hasGlobal = outside.some((file) => dirname(onDisk(file)) === global);
	return hasGlobal ? outside : [join(agentDir, "AGENTS.md"), ...outside];
}

/** Which of the files a preference may change a path the agent gave names, with ~ and relative to its folder. */
export function preferenceFile(
	given: string,
	allowed: readonly string[],
	cwd: string,
	home: string,
): string | undefined {
	const expanded = given === "~" || given.startsWith("~/") ? join(home, given.slice(1)) : given;
	const path = onDisk(isAbsolute(expanded) ? expanded : resolve(cwd, expanded));
	return allowed.find((file) => onDisk(file) === path);
}

/** A lesson's line in the index. */
function indexLine(lesson: Lesson): string {
	const title = lesson.title.length > MAX_TITLE ? `${lesson.title.slice(0, MAX_TITLE - 1)}…` : lesson.title;
	return `- ${lesson.id}: ${title}`;
}

function leftOutLine(count: number): string {
	return `${count} older ${count === 1 ? "lesson does" : "lessons do"} not fit; the lesson tool lists them.`;
}

export interface LessonIndex {
	text: string;
	/** The lessons it names. */
	ids: string[];
	/** How many accepted lessons did not fit. */
	left: number;
}

/** The index every session loads: the latest accepted lessons that fit under its cap, saying how many do not. */
export function lessonIndex(lessons: readonly Lesson[]): LessonIndex {
	const accepted = lessons.filter((lesson) => lesson.status === "accepted" && lesson.kind === "lesson");
	if (accepted.length === 0) return { text: "", ids: [], left: 0 };
	const lines: string[] = [];
	const ids: string[] = [];
	const text = (more: string[]) => {
		const left = accepted.length - lines.length - more.length;
		return [INDEX_HEADING, ...lines, ...more, ...(left > 0 ? [leftOutLine(left)] : [])].join("\n");
	};
	for (const lesson of accepted) {
		const line = indexLine(lesson);
		if (estimateTokens(text([line])) > INDEX_TOKEN_CAP) break;
		lines.push(line);
		ids.push(lesson.id);
	}
	return { text: text([]), ids, left: accepted.length - ids.length };
}

/** About how many tokens the index would take with every accepted lesson in it, cap or no cap. */
export function indexTokens(lessons: readonly Lesson[]): number {
	const accepted = lessons.filter((lesson) => lesson.status === "accepted" && lesson.kind === "lesson");
	if (accepted.length === 0) return 0;
	return estimateTokens([INDEX_HEADING, ...accepted.map(indexLine)].join("\n"));
}
