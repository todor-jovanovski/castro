import { describe, expect, it } from "vitest";
import { historyQuery, snippet, termRanges } from "./query.ts";

describe("the words you search session history with", () => {
	it("quote each word, so no punctuation is read as the index's syntax, and keep a quoted phrase whole", () => {
		expect(historyQuery('restart AND "No models available" session_id')).toEqual({
			match: '"restart" "and" "no models available" "session id"',
			terms: ["restart", "and", "no", "models", "available", "session", "id"],
		});
		expect(historyQuery('NEAR(a b) "unclosed phrase')).toEqual({
			match: '"near a" "b" "unclosed phrase"',
			terms: ["near", "a", "b", "unclosed", "phrase"],
		});
	});

	it("hold no query without a word", () => {
		expect(historyQuery("")).toBeUndefined();
		expect(historyQuery(' -- "" ** ')).toBeUndefined();
	});

	it("match the start of the last word while you type it, but not once it is done", () => {
		expect(historyQuery("connection res", { prefix: true })?.match).toBe('"connection" "res"*');
		expect(historyQuery("connection reset ", { prefix: true })?.match).toBe('"connection" "reset"');
		expect(historyQuery('"connection reset"', { prefix: true })?.match).toBe('"connection reset"');
	});
});

describe("a match's snippet", () => {
	it("marks the words searched for, short ones whole and longer ones as stemming finds them", () => {
		const text = "The restarted castro said no, then now, Not available: no models";
		const marked = termRanges(text, ["restart", "no", "available"]).map(([start, end]) => text.slice(start, end));
		expect(marked).toEqual(["restarted", "no", "available", "no"]);
	});

	it("is one line around the first of the longest word searched for, cut with … at either side", () => {
		const text = `${"word ".repeat(60)}\nconnection reset by peer\n${"more ".repeat(60)}`;
		const shown = snippet(text, ["reset", "connection"], 80);
		expect(shown).toContain("connection reset by peer");
		expect(shown.startsWith("…")).toBe(true);
		expect(shown.endsWith("…")).toBe(true);
		expect(shown).not.toContain("\n");
		expect(shown.length).toBeLessThanOrEqual(82);
		expect(snippet("short text", ["text"], 80)).toBe("short text");
	});
});
