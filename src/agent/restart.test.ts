import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type InstallLayout, installLayout } from "../setup/install-layout.ts";
import { restartArgs, restartEnvironment, restartProgram, startedWith } from "./restart.ts";

const SESSION = "/home/me/.castro/agent/sessions/--work--/2026-12-04_abc.jsonl";

describe("restartArgs", () => {
	it("continues the session alone where castro started plainly or went back to a session", () => {
		for (const started of [[], ["-c"], ["--resume"], ["--session", "abc"], ["--session-id", "abc"], ["--fork", "x"]]) {
			expect(restartArgs(started, SESSION)).toEqual(["--session", SESSION]);
			expect(restartArgs(started, undefined)).toEqual([]);
		}
	});

	it("keeps how castro runs, and leaves out the messages, the files and the session's name", () => {
		const started = [
			"-e",
			"./ext.ts",
			"--offline",
			"--name",
			"Release",
			"Fix the build",
			"@notes.md",
			"-a",
			"--tools",
			"read,bash",
			"--session-dir",
			"/sessions",
			"--verbose",
		];
		const kept = [
			"-e",
			"./ext.ts",
			"-a",
			"--tools",
			"read,bash",
			"--offline",
			"--session-dir",
			"/sessions",
			"--verbose",
		];
		expect(restartArgs(started, SESSION)).toEqual([...kept, "--session", SESSION]);
		expect(restartArgs(started, undefined)).toEqual(kept);
	});

	it("leaves the model to a continued session, and gives it to a new one", () => {
		const started = ["--provider", "anthropic", "--model", "opus", "--thinking", "high", "--api-key", "key"];
		expect(restartArgs(started, SESSION)).toEqual(["--session", SESSION]);
		expect(restartArgs(started, undefined)).toEqual(started);
	});

	it("keeps --agent-dir and packages' own flags, with their values apart from any message", () => {
		const started = ["--agent-dir", "/agent", "--plan", "--depth", "3", "--mode-x=fast", "Go"];
		expect(restartArgs(started, undefined)).toEqual(["--agent-dir", "/agent", "--plan", "--depth=3", "--mode-x=fast"]);
	});

	it("leaves out the task castro --task named, which the session keeps", () => {
		expect(restartArgs(["--task", "fix-login", "--plan"], SESSION)).toEqual(["--plan", "--session", SESSION]);
		expect(restartArgs(["--task=fix-login"], undefined)).toEqual([]);
	});

	it("starts a new session kept only in memory as castro started one", () => {
		expect(restartArgs(["--no-session"], undefined)).toEqual(["--no-session"]);
	});

	it("takes everything after -- for messages", () => {
		expect(restartArgs(["--", "--offline", "-e", "x"], undefined)).toEqual([]);
	});
});

describe("startedWith", () => {
	it("is the command line castro was given, when no restart started it", () => {
		expect(startedWith(["--model", "opus"], {})).toEqual(["--model", "opus"]);
	});

	it("is the command line of the castro a restart replaced, which a later restart starts a new session with", () => {
		const first = ["--model", "opus", "--thinking", "high", "Fix the build"];
		// /restart, continuing the session, leaves out the model and the thinking level, which the session keeps.
		const env = restartEnvironment({ HOME: "/home/me" }, first);
		const restarted = startedWith(restartArgs(first, SESSION), env);
		expect(restarted).toEqual(first);
		expect(env).toEqual({ HOME: "/home/me" });
		// /restart-and-clear after it starts a new session with them, as castro started its first one.
		expect(restartArgs(restarted, undefined)).toEqual(["--model", "opus", "--thinking", "high"]);
	});

	it("is the command line castro was given, when what a restart passed on is not one", () => {
		for (const passed of ["not json", '{"model":"opus"}', '["--model", 4]']) {
			const env: NodeJS.ProcessEnv = { CASTRO_STARTED_WITH: passed };
			expect(startedWith(["-c"], env)).toEqual(["-c"]);
			expect(env).toEqual({});
		}
	});
});

describe("restartProgram", () => {
	let home: string;
	let layout: InstallLayout;
	const execPath = "/usr/local/bin/node";

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "castro-restart-"));
		layout = installLayout(home);
		mkdirSync(join(layout.versionsDir, "0.2.0", "bin"), { recursive: true });
		writeFileSync(join(layout.versionsDir, "0.2.0", "bin", "castro.js"), "");
	});

	afterEach(() => rmSync(home, { recursive: true, force: true }));

	it("starts an installed version through the launcher, which runs the version current now", () => {
		const script = join(layout.versionsDir, "0.2.0", "bin", "castro.js");
		expect(restartProgram(["--session", SESSION], { layout, script, execPath, execArgv: [] })).toEqual({
			file: layout.launcher,
			args: [layout.launcher, "--session", SESSION],
		});
	});

	it("starts a build run from its folder as it was run", () => {
		const script = join(home, "checkout", "dist", "castro", "bin", "castro.js");
		expect(restartProgram(["--offline"], { layout, script, execPath, execArgv: ["--inspect"] })).toEqual({
			file: execPath,
			args: [execPath, "--inspect", script, "--offline"],
		});
	});
});
