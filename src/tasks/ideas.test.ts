import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	addIdea,
	blankIdea,
	changeIdea,
	findIdea,
	generalIdeasDir,
	ideaFile,
	ideasDir,
	listIdeas,
	openIdeaCount,
	openIdeas,
	splitIdea,
	takeUpIdea,
} from "./ideas.ts";

let root: string;
let home: string;
let project: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "castro-ideas-"));
	home = join(root, "home");
	project = join(root, "project");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("ideas", () => {
	it("take their title from what you typed, cut at a word when long", () => {
		expect(splitIdea("A dark mode for the orchestrator")).toEqual({
			title: "A dark mode for the orchestrator",
			text: "",
		});
		expect(splitIdea("Title\nMore about it\nand more")).toEqual({ title: "Title", text: "More about it\nand more" });
		const long = `Let the agent keep a scratchpad of commands. ${"It would remember them across sessions. ".repeat(3)}`;
		expect(splitIdea(long).title).toBe("Let the agent keep a scratchpad of commands.");
		expect(splitIdea(long).text).toBe(long.trim());
	});

	it("are kept one Markdown file each, and counted while open", async () => {
		const idea = await addIdea(ideasDir(project), false, {
			title: "Dark mode",
			text: "For the orchestrator",
			session: "s1",
		});
		expect(idea.id).toBe("dark-mode");
		expect(readFileSync(ideaFile(idea), "utf8")).toMatch(
			/^---\nstatus: open\nadded: .+\nsession: s1\n---\n# Dark mode\n\nFor the orchestrator\n$/,
		);
		const second = await addIdea(ideasDir(project), false, { title: "Dark mode", text: "" });
		expect(second.id).toBe("dark-mode-2");
		expect(openIdeaCount(project)).toBe(2);
		await changeIdea(second, (current) => ({ ...current, status: "done" }));
		expect(openIdeaCount(project)).toBe(1);
		expect(findIdea(project, "dark-mode")?.text).toBe("For the orchestrator");
		expect(findIdea(project, "../escape")).toBeUndefined();
	});

	it("taken up leave the open ones, and a general one moves into the project that takes it up", async () => {
		const general = await addIdea(generalIdeasDir(home), true, { title: "A new tool", text: "" });
		expect(general.id).toBe("general/a-new-tool");
		expect(openIdeas(project, home).map((idea) => idea.id)).toEqual(["general/a-new-tool"]);
		const taken = await takeUpIdea(general, project, "new-tool");
		expect(taken).toMatchObject({ id: "a-new-tool", general: false, status: "taken", tasks: ["new-tool"] });
		expect(existsSync(ideaFile(general))).toBe(false);
		expect(openIdeas(project, home)).toEqual([]);
	});

	it("left empty in the editor are not listed, and go after a day", async () => {
		const blank = await blankIdea(ideasDir(project), false, Date.parse("2026-12-05T10:00:00Z"));
		expect(listIdeas(ideasDir(project))).toEqual([]);
		expect(existsSync(ideaFile(blank))).toBe(true);
		const old = (Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000;
		utimesSync(ideaFile(blank), old, old);
		listIdeas(ideasDir(project));
		expect(existsSync(ideaFile(blank))).toBe(false);

		const written = await blankIdea(ideasDir(project), false);
		writeFileSync(ideaFile(written), "---\nstatus: open\n---\n# Written in the editor\n\nWith text.\n");
		expect(listIdeas(ideasDir(project)).map((idea) => idea.title)).toEqual(["Written in the editor"]);
	});
});
