import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	acceptedLessons,
	acceptLesson,
	allLessons,
	changeLesson,
	changePreview,
	findLesson,
	INDEX_TOKEN_CAP,
	indexTokens,
	type Lesson,
	type LessonStores,
	lessonFile,
	lessonIndex,
	lessonStores,
	listLessons,
	MAX_TEXT,
	MAX_WAITING,
	mergeLessons,
	moveLesson,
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
let stores: LessonStores;
/** The project's own store, where the tests' lessons are kept unless they say otherwise. */
let dir: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "castro-lessons-"));
	stores = lessonStores(join(root, "project"), join(root, "home"));
	dir = stores.project;
});

/** Proposes a lesson for this project, as most of these tests keep them. */
function propose(lesson: Parameters<typeof proposeLesson>[1], now?: number): Promise<Lesson> {
	return proposeLesson(stores, { scope: "project", ...lesson }, now);
}

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("lessons", () => {
	it("are proposed one Markdown file each, and read back as they were written", async () => {
		const lesson = await propose(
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
		expect(lesson.scope).toBe("project");
		expect(findLesson(stores, lesson.id)).toEqual(lesson);
		expect(findLesson(stores, "../escape")).toBeUndefined();
		expect(waitingLessons(dir)).toHaveLength(1);
		expect(acceptedLessons(dir)).toHaveLength(0);
	});

	it("are tips: a title of one short line, and a few sentences besides", async () => {
		await expect(propose({ title: "", text: "x" })).rejects.toThrow("needs a title");
		await expect(propose({ title: "One\nTwo", text: "x" })).rejects.toThrow("one line");
		await expect(propose({ title: "x".repeat(161), text: "x" })).rejects.toThrow("at most 160");
		await expect(propose({ title: "Long", text: "x".repeat(MAX_TEXT + 1) })).rejects.toThrow(
			"not the story of how it was found",
		);
		await expect(propose({ title: "Long why", text: "x", why: "x".repeat(301) })).rejects.toThrow("in a sentence");
	});

	it("are for every project unless they say otherwise, and a preference waits with them", async () => {
		const general = await proposeLesson(stores, { title: "Read the error before retrying", text: "x" });
		expect(general).toMatchObject({ scope: "general", dir: stores.general });
		const preference = await proposeLesson(stores, {
			title: "Fetch first",
			change: { file: join(root, "CLAUDE.md"), old: "", new: "- Fetch first." },
		});
		expect(preference).toMatchObject({ scope: "general", kind: "preference" });
		// A name one store has is free in neither, as the index names lessons of both alike.
		const same = await propose({ title: "Read the error before retrying", text: "y" });
		expect(same.id).toBe("read-the-error-before-2");
		expect(allLessons(stores).map((lesson) => [lesson.id, lesson.scope])).toHaveLength(3);
	});

	it("are one a session at most, and only a few wait at a time", async () => {
		await propose({ title: "First", text: "x", session: "s1" });
		await expect(propose({ title: "Second", text: "x", session: "s1" })).rejects.toThrow(
			"This session proposed the lesson first already",
		);
		await proposeLesson(stores, { title: "From another session", text: "x", scope: "general", session: "s2" });
		for (let index = 2; index < MAX_WAITING; index++) await propose({ title: `Lesson ${index}`, text: "x" });
		expect(allLessons(stores).filter((lesson) => lesson.status === "proposed")).toHaveLength(MAX_WAITING);
		await expect(propose({ title: "One more", text: "x" })).rejects.toThrow("/lessons");
	});

	it("move between every project and this one, as they are", async () => {
		const lesson = await propose({ title: "Build first", text: "Run the build.", why: "It bit." });
		const moved = await moveLesson(stores, lesson);
		expect(moved).toMatchObject({ id: "build-first", scope: "general", dir: stores.general, text: "Run the build." });
		expect(listLessons(dir)).toEqual([]);
		expect(findLesson(stores, "build-first")?.scope).toBe("general");
		const back = await moveLesson(stores, moved);
		expect(back.scope).toBe("project");
		expect(listLessons(stores.general)).toEqual([]);
	});

	it("are accepted, rejected, retired and restored", async () => {
		const first = await propose({ title: "First", text: "One" }, 1);
		const second = await propose({ title: "Second", text: "Two" }, 2);
		expect(await acceptLesson(stores, first, 10)).toBe('Accepted "First"');
		await expect(acceptLesson(stores, first)).rejects.toThrow("no longer waits");
		await rejectLesson(second);
		expect(listLessons(dir).map((lesson) => [lesson.id, lesson.status])).toEqual([["first", "accepted"]]);
		await changeLesson(first, (current) => ({ ...current, status: "retired" }));
		expect(acceptedLessons(dir)).toEqual([]);
		await changeLesson(first, (current) => ({ ...current, status: "accepted" }));
		expect(acceptedLessons(dir)).toMatchObject([{ id: "first", accepted: 10 }]);
	});

	it("that replace accepted ones retire them as they are accepted, of either scope", async () => {
		const old = await propose({ title: "Old", text: "Old text" });
		await acceptLesson(stores, old);
		await expect(propose({ title: "New", text: "x", replaces: ["missing"] })).rejects.toThrow(
			"no accepted lesson missing",
		);
		// A general lesson that grew out of the project's.
		const update = await proposeLesson(stores, { title: "New", text: "Both", replaces: ["old"] });
		expect(await acceptLesson(stores, update)).toBe('Accepted "New", retiring the lesson it replaces');
		expect(findLesson(stores, "old")?.status).toBe("retired");
		expect(findLesson(stores, "new")).toMatchObject({ status: "accepted", scope: "general", replaces: ["old"] });
	});

	it("merge into one new lesson, retiring them, when they are of one scope", async () => {
		const a = await propose({ title: "A", text: "Text A" }, 1);
		const b = await propose({ title: "B", text: "Text B" }, 2);
		await acceptLesson(stores, a, 3);
		await acceptLesson(stores, b, 4);
		const general = await proposeLesson(stores, { title: "C", text: "Text C" });
		await acceptLesson(stores, general);
		const of = (id: string) => findLesson(stores, id) as Lesson;
		await expect(mergeLessons(stores, [of("a"), of("c")])).rejects.toThrow("of one scope");
		const merged = await mergeLessons(stores, [of("b"), of("a")], 5);
		expect(merged).toMatchObject({
			title: "B",
			status: "accepted",
			replaces: ["b", "a"],
			text: "B\n\nText B\n\nA\n\nText A",
		});
		expect(acceptedLessons(dir).map((lesson) => lesson.id)).toEqual([merged.id]);
	});

	it("load as an index of the latest accepted that fit under its cap, saying how many do not", async () => {
		expect(lessonIndex([])).toEqual({ text: "", ids: [], left: 0 });
		const lessons: Lesson[] = Array.from({ length: 60 }, (_, index) => ({
			id: `lesson-${index}`,
			dir,
			scope: "project",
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
				"Lessons, one line each; read one's full text with the lesson tool when its line bears on your work:",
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
		const preference = await proposeLesson(stores, { title: "Fetch before branching", why: "It bit twice", change });
		expect(preference.kind).toBe("preference");
		expect(findLesson(stores, preference.id)?.change).toEqual(change);
		expect(changePreview(change, 1).lines).toEqual([
			{ kind: "context", text: "- Use plain dashes." },
			{ kind: "removed", text: "- Keep commits brief." },
			{ kind: "added", text: "- Keep commits brief." },
			{ kind: "added", text: "- Fetch before branching." },
		]);
		expect(await acceptLesson(stores, preference)).toBe(`Wrote "Fetch before branching" into ${file}`);
		expect(readFileSync(file, "utf8")).toBe(
			"# Rules\n\n- Use plain dashes.\n- Keep commits brief.\n- Fetch before branching.\n",
		);
		expect(allLessons(stores)).toEqual([]);
	});

	it("keep text with fences of its own exactly", async () => {
		const change = { file, old: "", new: "Run:\n```sh\nnpm test\n```\n" };
		const preference = await proposeLesson(stores, { title: "Run the tests", change });
		expect(findLesson(stores, preference.id)?.change).toEqual(change);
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
		const preference = await proposeLesson(stores, { title: "Short commits", change });
		writeFileSync(file, "# Rules\n");
		await expect(acceptLesson(stores, preference)).rejects.toThrow(PreferenceConflict);
		expect(changePreview(change).problem).toContain("no longer holds the text it would replace");
		expect(allLessons(stores)).toHaveLength(1);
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
