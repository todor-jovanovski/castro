import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { Paint, palette } from "../tui/palette.ts";
import type { SessionAnswer } from "./commands.ts";
import type { OpenSessionRecord, SessionState } from "./open-sessions.ts";
import { type SessionActions, SessionsView } from "./sessions-view.ts";

function session(pid: number, workspace: string, state: SessionState, title: string): OpenSessionRecord {
	return {
		pid,
		started: 0,
		castro: "0.2.0",
		socket: "",
		cwd: workspace,
		workspace,
		session: { id: String(pid), title },
		state,
		since: 0,
		detail: state === "working" ? "$ npm test" : undefined,
		model: { provider: "anthropic", id: "claude-opus-5-5" },
		context: { tokens: 42_000, window: 1_000_000, percent: 4.2 },
		updated: 0,
	};
}

function view(records: OpenSessionRecord[], actions: Partial<SessionActions> = {}) {
	let changed: () => void = () => {};
	const calls: string[] = [];
	let closed = false;
	let now = 10_000;
	const answer = (said: string): Promise<SessionAnswer> => Promise.resolve({ ok: true, said });
	const shown = new SessionsView({
		source: {
			sessions: () => records,
			limits: () => [
				{
					provider: "anthropic",
					updated: 0,
					source: "usage endpoint",
					windows: [{ kind: "session", label: "5h", used: 26, resetsAt: 3_600_000, length: 18_000_000 }],
				},
			],
			watch: (callback) => {
				changed = callback;
				return () => {};
			},
		},
		actions: {
			go: async (record) => {
				calls.push(`go ${record.pid}`);
				return { close: true };
			},
			stop: (record) => {
				calls.push(`stop ${record.pid}`);
				return answer("Stopped its run");
			},
			message: (record, text) => {
				calls.push(`message ${record.pid} ${text}`);
				return answer("Sent");
			},
			...actions,
		},
		paint: () => new Paint(palette("dark"), "truecolor"),
		requestRender: () => {},
		close: () => {
			closed = true;
		},
		height: () => 14,
		now: () => now,
	});
	return {
		shown,
		later: (ms: number) => {
			now += ms;
		},
		calls,
		closed: () => closed,
		changed: () => changed(),
		screen: () => shown.render(100).map(stripTerminalSequences).join("\n"),
	};
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("SessionsView", () => {
	it("shows each workspace's sessions, those waiting first, under the limit windows", () => {
		const { screen, shown, later } = view([
			session(1, "/p/api", "working", "Fix the flaky test"),
			session(2, "/p/api", "waiting", "Upgrade .NET"),
		]);
		// The meters fill from nothing as the view opens.
		expect(screen().split("\n")[0]).toMatch(/5h .* 0% 59m/);
		later(60_000);
		const lines = screen().split("\n");
		expect(lines).toHaveLength(14);
		expect(lines[0]).toMatch(/castro sessions .*5h .* 26% 58m/);
		expect(lines[2]).toContain("api  /p/api");
		expect(lines[3]).toMatch(/▌ ◆ waiting Upgrade \.NET .* opus-5-5 4%/);
		expect(lines[4]).toMatch(/working Fix the flaky test {2}\$ npm test/);
		expect(lines.at(-1)).toMatch(/enter go · s stop · m message · q quit .*2 open · 1 waiting/);
		shown.dispose();
	});

	it("goes to, stops and messages the selected session, and closes on q", async () => {
		const records = [session(1, "/p/api", "idle", "One"), session(2, "/p/api", "working", "Two")];
		const { shown, calls, closed, screen } = view(records);
		shown.handleInput("j");
		shown.handleInput("s");
		await settle();
		expect(screen()).toContain("Stopped its run");
		shown.handleInput("m");
		for (const key of "Run it") shown.handleInput(key);
		expect(screen()).toContain("message to Two › Run it");
		shown.handleInput("\r");
		await settle();
		expect(screen()).toContain("Sent: Run it");
		// k as a terminal with the Kitty keyboard protocol reports it.
		shown.handleInput("\x1b[107u");
		shown.handleInput("\r");
		await settle();
		expect(calls).toEqual(["stop 2", "message 2 Run it", "go 1"]);
		expect(closed()).toBe(true);
		shown.dispose();
	});

	it("keeps the selection on its session as the list changes, and says when there are none", () => {
		const records = [session(1, "/p/api", "idle", "One"), session(2, "/p/api", "idle", "Two")];
		const shown = view(records);
		shown.shown.handleInput("j");
		expect(shown.shown.selected?.pid).toBe(2);
		records.reverse();
		shown.changed();
		expect(shown.shown.selected?.pid).toBe(2);
		records.splice(0);
		shown.changed();
		expect(shown.screen()).toContain("No open sessions.");
		shown.shown.dispose();
	});
});
