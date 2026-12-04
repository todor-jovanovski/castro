import { describe, expect, it } from "vitest";
import { describeToolCall, oneLine, SessionStateTracker } from "./session-state.ts";

function tracker() {
	let now = 1000;
	const tracked = new SessionStateTracker(() => now);
	return {
		tracked,
		at: (time: number) => {
			now = time;
		},
	};
}

describe("SessionStateTracker", () => {
	it("works through a run, says what it does, and settles idle with the start of its answer", () => {
		const { tracked, at } = tracker();
		tracked.started(true);
		expect(tracked.current).toEqual({ state: "idle", since: 1000, detail: undefined });
		at(2000);
		tracked.runStarted();
		tracked.toolStarted("$ npm test");
		expect(tracked.current).toEqual({ state: "working", since: 2000, detail: "$ npm test" });
		at(3000);
		tracked.answered("All **40** tests pass in `npm test`.\n\nThe flaky one was a race.");
		tracked.runEnded({ aborted: false });
		tracked.settled(false);
		expect(tracked.current).toEqual({ state: "idle", since: 3000, detail: "All 40 tests pass in npm test." });
	});

	it("fails with the error of a run that failed, and says a stopped one was stopped", () => {
		const { tracked, at } = tracker();
		tracked.runStarted();
		tracked.runEnded({ error: "overloaded_error: Overloaded", aborted: false });
		at(5000);
		tracked.settled(false);
		expect(tracked.current).toEqual({ state: "failed", since: 5000, detail: "overloaded_error: Overloaded" });
		tracked.runStarted();
		tracked.runEnded({ aborted: true });
		tracked.settled(true);
		expect(tracked.current).toMatchObject({ state: "idle", detail: "stopped" });
	});

	it("waits on a question, and goes back to what it did once it is answered", () => {
		const { tracked, at } = tracker();
		tracked.runStarted();
		tracked.toolStarted("edit src/app.ts");
		at(2000);
		tracked.promptOpened("Allow the edit?");
		expect(tracked.current).toEqual({ state: "waiting", since: 2000, detail: "Allow the edit?" });
		at(3000);
		tracked.promptClosed(false);
		expect(tracked.current).toEqual({ state: "working", since: 1000, detail: "edit src/app.ts" });
		tracked.runEnded({ error: "boom", aborted: false });
		tracked.settled(false);
		tracked.promptOpened("Carry on?");
		tracked.promptClosed(true);
		expect(tracked.current).toMatchObject({ state: "failed", detail: "boom" });
	});

	it("keeps waiting on an open question while the run under it ends", () => {
		const { tracked, at } = tracker();
		tracked.runStarted();
		at(2000);
		tracked.promptOpened("Carry on?");
		tracked.answered("Done.");
		tracked.runEnded({ aborted: false });
		tracked.settled(false);
		expect(tracked.current).toEqual({ state: "waiting", since: 2000, detail: "Carry on?" });
		tracked.promptClosed(true);
		expect(tracked.current).toMatchObject({ state: "idle", detail: "Done." });
	});
});

describe("describeToolCall", () => {
	it("says what a call does in a few words, with paths in the session's folder relative", () => {
		expect(describeToolCall("bash", { command: "npm test\nnpm run lint" }, "/w")).toBe("$ npm test");
		expect(describeToolCall("read", { path: "/w/src/app.ts" }, "/w")).toBe("read src/app.ts");
		expect(describeToolCall("edit", { path: "/elsewhere/a.ts" }, "/w")).toBe("edit /elsewhere/a.ts");
		expect(describeToolCall("grep", { pattern: "TODO" }, "/w")).toBe('grep "TODO"');
		expect(describeToolCall("usages", { symbol: "EditorLink" }, "/w")).toBe("usages of EditorLink");
		expect(describeToolCall("web_search", {}, "/w")).toBe("web_search");
	});
});

describe("oneLine", () => {
	it("takes the first line with text, flattened and cut", () => {
		expect(oneLine("\n\n  First   line  \nsecond")).toBe("First line");
		expect(oneLine("x".repeat(200), 10)).toBe(`${"x".repeat(9)}…`);
	});
});
