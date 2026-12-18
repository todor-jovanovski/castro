import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { Paint, palette } from "../tui/palette.ts";
import { LessonView } from "./lesson-view.ts";
import type { Lesson } from "./lessons.ts";

const paint = new Paint(palette("dark"), "truecolor");

function lesson(id: string, status: Lesson["status"], extra: Partial<Lesson> = {}): Lesson {
	return {
		id,
		dir: "/p/lessons",
		scope: "project",
		kind: "lesson",
		status,
		title: `Title of ${id}`,
		text: `Text of ${id}`,
		why: `Why ${id}`,
		added: 0,
		accepted: status === "proposed" ? undefined : 0,
		replaces: [],
		...extra,
	};
}

function view(lessons: Lesson[]) {
	const calls: string[] = [];
	const record = (name: string) => async (what: Lesson | Lesson[]) => {
		calls.push(`${name} ${Array.isArray(what) ? what.map((each) => each.id).join("+") : what.id}`);
		const reviewed = !Array.isArray(what) && lessons.find((each) => each.id === what.id);
		if (reviewed && name === "accept") reviewed.status = "accepted";
		if (reviewed && name === "reject") lessons.splice(lessons.indexOf(reviewed), 1);
		return {};
	};
	let closed = false;
	const component = new LessonView({
		source: {
			lessons: () => lessons,
			watch: () => () => {},
			taskName: (id) => (id === "t1" ? "login" : undefined),
			preview: () => ({
				lines: [
					{ kind: "context", text: "- Use plain dashes." },
					{ kind: "added", text: "- Fetch first." },
				],
			}),
			shortPath: (path) => path.replace("/Users/me", "~"),
		},
		actions: {
			accept: record("accept"),
			reject: record("reject"),
			edit: record("edit"),
			retire: record("retire"),
			restore: record("restore"),
			move: record("move"),
			merge: record("merge"),
		},
		project: "castro",
		paint: () => paint,
		requestRender: () => {},
		close: () => {
			closed = true;
		},
		height: () => 30,
		now: () => 60_000,
	});
	const screen = () => component.render(120).map(stripTerminalSequences).join("\n");
	const press = async (key: string) => {
		component.handleInput(key);
		await new Promise((resolve) => setImmediate(resolve));
	};
	return { component, calls, screen, press, closed: () => closed };
}

describe("/lessons", () => {
	it("lists the proposals waiting, then the lessons, with the selected one's text and why below", () => {
		const { screen, component } = view([
			lesson("waiting", "proposed", { task: "t1", replaces: ["kept"] }),
			lesson("kept", "accepted"),
			lesson("gone", "retired"),
		]);
		const shown = screen();
		expect(shown).toMatch(/lessons +castro · 1 to review · 1 lesson, about \d+ of 1,500 tokens/);
		expect(shown.indexOf("│ to review ")).toBeLessThan(shown.indexOf("Title of kept"));
		expect(shown).toMatch(/Title of waiting +castro · login · 1m ago/);
		expect(shown).toContain("Text of waiting");
		expect(shown).toContain("Why: Why waiting");
		expect(shown).toContain("Replaces: Title of kept");
		expect(shown).not.toContain("Title of gone");
		expect(shown).toContain("enter accept · e edit · r reject · s every project");
		component.dispose();
	});

	it("lists the lessons for every project apart from this project's, and s moves one between them", async () => {
		const { screen, press, calls } = view([
			lesson("everywhere", "proposed", { scope: "general" }),
			lesson("tip", "accepted", { scope: "general" }),
			lesson("local", "accepted"),
		]);
		const shown = screen();
		expect(shown).toMatch(/Title of everywhere +every project · 1m ago/);
		const at = (text: string) => shown.indexOf(text);
		expect(at("│ for every project ")).toBeGreaterThan(at("Title of everywhere"));
		expect(at("Title of tip")).toBeGreaterThan(at("│ for every project "));
		expect(at("│ for castro ")).toBeGreaterThan(at("Title of tip"));
		expect(at("Title of local")).toBeGreaterThan(at("│ for castro "));
		expect(shown).toContain("s this project only");
		await press("s");
		await press("j");
		await press(" ");
		await press(" ");
		await press("m");
		expect(screen()).toContain("Merge lessons of one scope");
		expect(calls).toEqual(["move everywhere"]);
	});

	it("accepts and rejects proposals, retires lessons and merges those marked", async () => {
		const { press, calls, screen } = view([
			lesson("waiting", "proposed"),
			lesson("unwanted", "proposed"),
			lesson("one", "accepted"),
			lesson("two", "accepted"),
		]);
		await press("\r");
		await press("r");
		await press("j");
		await press("x");
		await press("m");
		expect(screen()).toContain("Space marks the lessons to merge, two or more");
		await press(" ");
		await press(" ");
		expect(screen()).toContain("m merge 2");
		await press("m");
		expect(calls).toEqual(["accept waiting", "reject unwanted", "retire one", "merge one+two"]);
	});

	it("goes through the queue with Enter and r, each review selecting the next proposal", async () => {
		const { press, calls } = view([
			lesson("first", "proposed"),
			lesson("second", "proposed"),
			lesson("third", "proposed"),
			lesson("kept", "accepted"),
		]);
		await press("\r");
		await press("r");
		await press("\r");
		await press("\r");
		expect(calls).toEqual(["accept first", "reject second", "accept third"]);
	});

	it("shows the retired lessons, from which o restores one", async () => {
		const { press, calls, screen } = view([lesson("kept", "accepted"), lesson("gone", "retired")]);
		await press("a");
		expect(screen()).toContain("retired lessons");
		expect(screen()).toContain("Title of gone");
		expect(screen()).not.toContain("Title of kept");
		await press("o");
		expect(calls).toEqual(["restore gone"]);
	});

	it("shows a preference's file and diff, and asks to merge or retire some past the index's cap", () => {
		const many = Array.from({ length: 80 }, (_, index) =>
			lesson(`lesson-${index}`, "accepted", {
				title: `A long title of a lesson that runs on and on, as the agent writes them, number ${index}`,
			}),
		);
		const preference = lesson("prefer", "proposed", {
			kind: "preference",
			text: "",
			change: { file: "/Users/me/projects/CLAUDE.md", old: "", new: "- Fetch first." },
		});
		const shown = view([preference, ...many]).screen();
		expect(shown).toContain("merge or retire some");
		expect(shown).toMatch(/Title of prefer +preference · 1m ago/);
		expect(shown).toContain("~/projects/CLAUDE.md");
		expect(shown).toContain("  - Use plain dashes.");
		expect(shown).toContain("+ - Fetch first.");
	});
});
