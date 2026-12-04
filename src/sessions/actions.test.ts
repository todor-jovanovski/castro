import { describe, expect, it } from "vitest";
import { goToSession, outsideHerdr, resumeCommand } from "./actions.ts";
import type { OpenSessionRecord } from "./open-sessions.ts";

function record(file: string | undefined, herdr?: OpenSessionRecord["herdr"]): OpenSessionRecord {
	return {
		pid: 4242,
		started: 0,
		castro: "0.2.0",
		socket: "",
		cwd: "/p/api",
		workspace: "/p/api",
		herdr,
		session: { id: "0199", file, title: "Fix the login" },
		state: "idle",
		since: 0,
		updated: 0,
	};
}

describe("going to a session outside herdr", () => {
	it("says how to resume it once it quits, quoting a path the shell would split", () => {
		expect(resumeCommand(record("/s/a.jsonl"))).toBe("castro --session /s/a.jsonl");
		expect(resumeCommand(record("/s/it's here.jsonl"))).toBe("castro --session '/s/it'\\''s here.jsonl'");
		expect(outsideHerdr(record("/s/a.jsonl"))).toBe(
			'"Fix the login" runs outside herdr, as pid 4242 in /p/api; once it quits, castro --session /s/a.jsonl resumes it',
		);
	});

	it("says a session kept only in memory cannot be resumed", async () => {
		expect(resumeCommand(record(undefined))).toBeUndefined();
		expect(outsideHerdr(record(undefined))).toBe(
			'"Fix the login" runs outside herdr, as pid 4242 in /p/api, kept only in memory',
		);
		expect(await goToSession(record(undefined))).toMatchObject({ there: false });
	});

	it("says when the session's herdr session is gone", async () => {
		const gone = record("/s/a.jsonl", { session: "/tmp/castro-no-such-herdr/herdr.sock", pane: "w1:p1" });
		expect(await goToSession(gone)).toEqual({ there: false, said: "Its herdr session is gone" });
	});
});
