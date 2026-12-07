import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	acceptedLessons,
	acceptLesson,
	changeLesson,
	changePreview,
	findLesson,
	INDEX_TOKEN_CAP,
	indexTokens,
	type Lesson,
	lessonFile,
	lessonIndex,
	lessonsDir,
	listLessons,
	MAX_WAITING,
	mergeLessons,
	PreferenceConflict,
	preferenceFile,
	preferenceFiles,
	proposeLesson,
	rejectLesson,
	waitingLessons,
	withChange,
} from "./lessons.ts";
import { estimateTokens } from "./task-state.ts";

let root: string;
let project: string;
let dir: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "castro-lessons-"));
	project = join(root, "project");
	dir = lessonsDir(project);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("lessons", () => {
	it("are proposed one Markdown file each, and read back as they were written", async () => {
		const lesson = await proposeLesson(
			dir,
			{
				title: "Fetch before branching: a branch cut from a stale main waits behind",
				text: "Run git fetch first.\n\n## Not a section of Castro's\n\n```\n## Why\n```",
				why: "A pull request sat behind main for an hour.",
				session: "s1",
				task: "t1",
			},
			Date.parse("2026-12-06T10:00:00Z"),
		);
		expect(lesson.id).toBe("fetch-before-branching-a");
		expect(readFileSync(lessonFile(lesson), "utf8")).toBe(
			[
				"---",
				"status: proposed",
				"kind: lesson",
				"added: 2026-12-06T10:00:00.000Z",
				"session: s1",
				"task: t1",
				"---",
				"# Fetch before branching: a branch cut from a stale main waits behind",
				"",
				"Run git fetch first.",
				"",
				"## Not a section of Castro's",
				"",
				"```",
				"## Why",
				"```",
				"",
				"## Why",
				"",
				"A pull request sat behind main for an hour.",
				"",
			].join("\n"),
		);
		expect(findLesson(project, lesson.id)).toEqual(lesson);
		expect(findLesson(project, "../escape")).toBeUndefined();
		expect(waitingLessons(project)).toHaveLength(1);
		expect(acceptedLessons(project)).toHaveLength(0);
	});

	it("take a title of one short line", async () => {
		await expect(proposeLesson(dir, { title: "", text: "x" })).rejects.toThrow("needs a title");
		await expect(proposeLesson(dir, { title: "One\nTwo", text: "x" })).rejects.toThrow("one line");
		await expect(proposeLesson(dir, { title: "x".repeat(161), text: "x" })).rejects.toThrow("at most 160");
	});

	it("wait at most so many in a project", async () => {
		for (let index = 0; index < MAX_WAITING; index++) await proposeLesson(dir, { title: `Lesson ${index}`, text: "x" });
		await expect(proposeLesson(dir, { title: "One more", text: "x" })).rejects.toThrow("/lessons");
	});

	it("are accepted, rejected, retired and restored", async () => {
		const first = await proposeLesson(dir, { title: "First", text: "One" }, 1);
		const second = await proposeLesson(dir, { title: "Second", text: "Two" }, 2);
		expect(await acceptLesson(first, 10)).toBe('Accepted "First"');
		await expect(acceptLesson(first)).rejects.toThrow("no longer waits");
		await rejectLesson(second);
		expect(listLessons(dir).map((lesson) => [lesson.id, lesson.status])).toEqual([["first", "accepted"]]);
		await changeLesson(first, (current) => ({ ...current, status: "retired" }));
		expect(acceptedLessons(project)).toEqual([]);
		await changeLesson(first, (current) => ({ ...current, status: "accepted" }));
		expect(acceptedLessons(project)).toMatchObject([{ id: "first", accepted: 10 }]);
	});

	it("that replace accepted ones retire them as they are accepted", async () => {
		const old = await proposeLesson(dir, { title: "Old", text: "Old text" });
		await acceptLesson(old);
		await expect(proposeLesson(dir, { title: "New", text: "x", replaces: ["missing"] })).rejects.toThrow(
			"no accepted lesson missing",
		);
		const update = await proposeLesson(dir, { title: "New", text: "Both", replaces: ["old"] });
		expect(await acceptLesson(update)).toBe('Accepted "New", retiring the lesson it replaces');
		expect(findLesson(project, "old")?.status).toBe("retired");
		expect(findLesson(project, "new")).toMatchObject({ status: "accepted", replaces: ["old"] });
	});

	it("merge into one new lesson, retiring them", async () => {
		const a = await proposeLesson(dir, { title: "A", text: "Text A" }, 1);
		const b = await proposeLesson(dir, { title: "B", text: "Text B" }, 2);
		await acceptLesson(a, 3);
		await acceptLesson(b, 4);
		const merged = await mergeLessons(dir, [findLesson(project, "b") as Lesson, findLesson(project, "a") as Lesson], 5);
		expect(merged).toMatchObject({
			title: "B",
			status: "accepted",
			replaces: ["b", "a"],
			text: "B\n\nText B\n\nA\n\nText A",
		});
		expect(acceptedLessons(project).map((lesson) => lesson.id)).toEqual([merged.id]);
	});

	it("load as an index of the latest accepted that fit under its cap, saying how many do not", async () => {
		expect(lessonIndex([])).toEqual({ text: "", ids: [], left: 0 });
		const lessons: Lesson[] = Array.from({ length: 60 }, (_, index) => ({
			id: `lesson-${index}`,
			dir,
			kind: "lesson",
			status: "accepted",
			title: `A lesson with a long title that runs on for a while, as the agent writes them, number ${index}`,
			text: "",
			why: "",
			added: index,
			accepted: index,
			replaces: [],
		}));
		const index = lessonIndex([...lessons].reverse());
		expect(index.ids[0]).toBe("lesson-59");
		expect(index.left).toBe(60 - index.ids.length);
		expect(index.text).toContain(`\n${index.left} older lessons do not fit; the lesson tool lists them.`);
		expect(estimateTokens(index.text)).toBeLessThanOrEqual(INDEX_TOKEN_CAP);
		expect(indexTokens(lessons)).toBeGreaterThan(INDEX_TOKEN_CAP);
		const small = lessonIndex(lessons.slice(0, 2));
		expect(small.text).toBe(
			[
				"Lessons learned in this project, one line each; read one's full text with the lesson tool when its line bears on your work:",
				`- lesson-0: ${lessons[0]?.title}`,
				`- lesson-1: ${lessons[1]?.title}`,
			].join("\n"),
		);
	});
});

describe("preferences", () => {
	let file: string;

	beforeEach(() => {
		file = join(root, "CLAUDE.md");
		writeFileSync(file, "# Rules\n\n- Use plain dashes.\n- Keep commits brief.\n");
	});

	it("are kept with their exact change, and written into the file as they are accepted", async () => {
		const change = { file, old: "- Keep commits brief.\n", new: "- Keep commits brief.\n- Fetch before branching.\n" };
		const preference = await proposeLesson(dir, { title: "Fetch before branching", why: "It bit twice", change });
		expect(preference.kind).toBe("preference");
		expect(findLesson(project, preference.id)?.change).toEqual(change);
		expect(changePreview(change, 1).lines).toEqual([
			{ kind: "context", text: "- Use plain dashes." },
			{ kind: "removed", text: "- Keep commits brief." },
			{ kind: "added", text: "- Keep commits brief." },
			{ kind: "added", text: "- Fetch before branching." },
		]);
		expect(await acceptLesson(preference)).toBe(`Wrote "Fetch before branching" into ${file}`);
		expect(readFileSync(file, "utf8")).toBe(
			"# Rules\n\n- Use plain dashes.\n- Keep commits brief.\n- Fetch before branching.\n",
		);
		expect(listLessons(dir)).toEqual([]);
	});

	it("keep text with fences of its own exactly", async () => {
		const change = { file, old: "", new: "Run:\n```sh\nnpm test\n```\n" };
		const preference = await proposeLesson(dir, { title: "Run the tests", change });
		expect(findLesson(project, preference.id)?.change).toEqual(change);
	});

	it("add at the end of the file when they replace nothing, creating it if need be", () => {
		expect(withChange("# Rules\n\n- One.\n\n", { file, old: "", new: "- Two.\n" })).toBe(
			"# Rules\n\n- One.\n\n- Two.\n",
		);
		expect(withChange(undefined, { file, old: "", new: "- Two." })).toBe("- Two.\n");
		expect(changePreview({ file, old: "", new: "- Three." }, 1).lines).toEqual([
			{ kind: "context", text: "- Keep commits brief." },
			{ kind: "added", text: "- Three." },
		]);
	});

	it("write nothing once the file no longer holds their old text once", async () => {
		const change = { file, old: "- Keep commits brief.", new: "- Keep commits short." };
		const preference = await proposeLesson(dir, { title: "Short commits", change });
		writeFileSync(file, "# Rules\n");
		await expect(acceptLesson(preference)).rejects.toThrow(PreferenceConflict);
		expect(changePreview(change).problem).toContain("no longer holds the text it would replace");
		expect(listLessons(dir)).toHaveLength(1);
		expect(() => withChange("a a", { file, old: "a", new: "b" })).toThrow("2 times");
		expect(withChange("cost $1", { file, old: "$1", new: "$& and $2" })).toBe("cost $& and $2");
	});

	it("change only the files loaded from outside the repository, and the global one", () => {
		const agentDir = join(root, "agent");
		const repository = join(root, "work", "repo");
		mkdirSync(join(repository, "docs"), { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		const above = join(root, "work", "CLAUDE.md");
		const inside = join(repository, "AGENTS.md");
		writeFileSync(above, "");
		writeFileSync(inside, "");
		const allowed = preferenceFiles([above, inside], [repository], agentDir);
		expect(allowed).toEqual([join(agentDir, "AGENTS.md"), above]);
		const global = join(agentDir, "CLAUDE.md");
		writeFileSync(global, "");
		expect(preferenceFiles([global, above, inside], [repository], agentDir)).toEqual([global, above]);
		expect(preferenceFile("../CLAUDE.md", allowed, repository, root)).toBe(above);
		expect(preferenceFile("~/work/CLAUDE.md", allowed, repository, root)).toBe(above);
		expect(preferenceFile("AGENTS.md", allowed, repository, root)).toBeUndefined();
		symlinkSync(above, join(root, "linked.md"));
		expect(preferenceFile(join(root, "linked.md"), allowed, repository, root)).toBe(above);
	});
});
