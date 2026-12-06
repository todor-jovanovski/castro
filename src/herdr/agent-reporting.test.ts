import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
	HerdrChannel,
	herdrArgs,
	isAcceptedResumeArgv,
	onTerminalLost,
	type Report,
	resumableSession,
} from "./agent-reporting.ts";

const pane = { bin: "/bin/herdr", paneId: "w1:p1" };
const state = (state: "idle" | "working"): Report => ({ kind: "state", state, message: undefined, session: undefined });

/** A herdr that answers each command only when the test says so. */
function slowHerdr() {
	const calls: string[][] = [];
	const pending: (() => void)[] = [];
	const run = (_bin: string, args: string[]) => {
		calls.push(args);
		return new Promise<undefined>((resolve) => pending.push(() => resolve(undefined)));
	};
	const answer = async () => {
		pending.shift()?.();
		await new Promise((resolve) => setImmediate(resolve));
	};
	return { calls, run, answer };
}

describe("HerdrChannel", () => {
	it("sends one report at a time, and only the newest of those that waited", async () => {
		const herdr = slowHerdr();
		const channel = new HerdrChannel(pane, herdr.run, () => 1000);
		channel.send(state("working"));
		channel.send(state("idle"));
		channel.send(state("working"));
		expect(herdr.calls).toHaveLength(1);
		await herdr.answer();
		expect(herdr.calls).toHaveLength(2);
		expect(herdr.calls[1]).toContain("working");
		await herdr.answer();
		expect(herdr.calls).toHaveLength(2);
	});

	it("numbers reports by the clock, always higher than the last", async () => {
		const herdr = slowHerdr();
		const channel = new HerdrChannel(pane, herdr.run, () => 5000);
		channel.send(state("working"));
		await herdr.answer();
		channel.send(state("idle"));
		await herdr.answer();
		const seqs = herdr.calls.map((args) => Number(args[args.indexOf("--seq") + 1]));
		expect(seqs).toEqual([5000, 5001]);
	});

	it("sends the release last, after the report in flight, dropping those that waited", async () => {
		const herdr = slowHerdr();
		const channel = new HerdrChannel(pane, herdr.run);
		channel.send(state("working"));
		channel.send(state("idle"));
		const released = channel.sendLast({ kind: "release" });
		await herdr.answer();
		await herdr.answer();
		await released;
		expect(herdr.calls.map((args) => args[1])).toEqual(["report-agent", "release-agent"]);
	});

	it("passes herdr's errors on", async () => {
		const errors: string[] = [];
		const channel = new HerdrChannel(pane, async () => "no such pane");
		channel.onError = (message) => errors.push(message);
		await channel.sendLast(state("idle"));
		expect(errors).toEqual(["no such pane"]);
	});
});

describe("herdrArgs", () => {
	it("reports the state, the session and its resume command", () => {
		const session = resumableSession("0198-id", "/home/me/.castro/agent/sessions/s.jsonl");
		expect(herdrArgs("w1:p1", { kind: "state", state: "blocked", message: "Allow?", session }, 7)).toEqual([
			"pane",
			"report-agent",
			"w1:p1",
			"--source",
			"castro",
			"--agent",
			"castro",
			"--seq",
			"7",
			"--state",
			"blocked",
			"--message",
			"Allow?",
			"--agent-session-id",
			"0198-id",
			"--agent-session-path",
			"/home/me/.castro/agent/sessions/s.jsonl",
			"--",
			"castro",
			"--session",
			"/home/me/.castro/agent/sessions/s.jsonl",
		]);
	});
});

describe("the session's title", () => {
	it("is display-only metadata herdr shows for the pane, cleared when there is none", () => {
		expect(herdrArgs("w1:p1", { kind: "title", title: "Fix the login" }, 9)).toEqual([
			"pane",
			"report-metadata",
			"w1:p1",
			"--source",
			"castro",
			"--agent",
			"castro",
			"--seq",
			"9",
			"--title",
			"Fix the login",
		]);
		expect(herdrArgs("w1:p1", { kind: "title", title: undefined }, 9).at(-1)).toBe("--clear-title");
	});

	it("follows the state it was sent after, each kind's newest report kept while one is in flight", async () => {
		const herdr = slowHerdr();
		const channel = new HerdrChannel(pane, herdr.run, () => 2000);
		channel.send(state("working"));
		channel.send({ kind: "title", title: "Fix the login" });
		channel.send(state("idle"));
		channel.send({ kind: "title", title: "Fix the login form" });
		await herdr.answer();
		await herdr.answer();
		await herdr.answer();
		expect(herdr.calls.map((args) => args.at(-1))).toEqual(["working", "Fix the login form", "idle"]);
	});
});

describe("resumableSession", () => {
	it("resumes by path, by id when herdr would refuse the path, and not at all without a file", () => {
		expect(resumableSession("id", "/a/b.jsonl")?.resumeArgv).toEqual(["castro", "--session", "/a/b.jsonl"]);
		expect(resumableSession("id", "/it's/b.jsonl")?.resumeArgv).toEqual(["castro", "--session", "id"]);
		expect(resumableSession("id", undefined)).toBeUndefined();
	});

	it("follows herdr's limits on resume commands", () => {
		expect(isAcceptedResumeArgv(["castro", "a\nb"])).toBe(false);
		expect(isAcceptedResumeArgv(["castro", "x".repeat(9000)])).toBe(false);
		expect(isAcceptedResumeArgv(Array.from({ length: 65 }, () => "a"))).toBe(false);
		expect(isAcceptedResumeArgv(["castro", "--session", "/ok path/ünïcode.jsonl"])).toBe(true);
	});
});

describe("onTerminalLost", () => {
	function failure(code: string): NodeJS.ErrnoException {
		return Object.assign(new Error(code), { code });
	}

	it("tells when a stream fails as one whose terminal went away does", () => {
		const stream = new EventEmitter();
		let lost = 0;
		onTerminalLost([stream], () => lost++);
		stream.emit("error", failure("EIO"));
		stream.emit("error", failure("ENOTTY"));
		expect(lost).toBe(2);
	});

	it("throws on any other error, as Node would, unless another listener takes it", () => {
		const stream = new EventEmitter();
		let lost = 0;
		onTerminalLost([stream], () => lost++);
		expect(() => stream.emit("error", failure("EACCES"))).toThrow("EACCES");
		stream.on("error", () => {});
		expect(() => stream.emit("error", failure("EACCES"))).not.toThrow();
		expect(lost).toBe(0);
	});
});
