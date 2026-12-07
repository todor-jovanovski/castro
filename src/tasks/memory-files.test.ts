import { describe, expect, it } from "vitest";
import { slugOf, titleAndRest } from "./memory-files.ts";

describe("the files of ideas and lessons", () => {
	it("are named after their titles, cut at a word", () => {
		expect(slugOf("Dark mode!", "idea")).toBe("dark-mode");
		expect(slugOf("Run npm ci before the tests", "lesson", 24)).toBe("run-npm-ci-before-the");
		expect(slugOf("Fetch before branching: a branch", "lesson", 24)).toBe("fetch-before-branching-a");
		expect(slugOf("Supercalifragilisticexpialidocious", "lesson", 10)).toBe("supercalif");
		expect(slugOf("…", "lesson")).toBe("lesson");
	});

	it("take their title from their first heading", () => {
		expect(titleAndRest("# Title\n\nText")).toEqual({ title: "Title", rest: ["", "Text"] });
		expect(titleAndRest("Plain first line\nMore")).toEqual({ title: "Plain first line", rest: ["More"] });
	});
});
