import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type BackgroundCommand, BackgroundCommands, type CommandSpec } from "./commands.ts";
import { describeCommand, duration, lastLines, plainOutput, stateText } from "./describe.ts";

const roots: string[] = [];
const managers: BackgroundCommands[] = [];
afterEach(async () => {
	for (const manager of managers.splice(0)) {
		manager.killAll();
		manager.removeLogs();
	}
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function manager(): { commands: BackgroundCommands; root: string } {
	const root = mkdtempSync("/tmp/castro-bg-");
	roots.push(root);
	const commands = new BackgroundCommands(root);
	managers.push(commands);
	return { commands, root };
}

function spec(command: string): CommandSpec {
	return { command, cwd: "/tmp", env: process.env, shell: { shell: "/bin/bash", args: ["-c"] }, session: "s1" };
}

function ended(commands: BackgroundCommands): Promise<BackgroundCommand> {
	return new Promise((resolve) => {
		const stop = commands.onEnd((command) => {
			stop();
			resolve(command);
		});
	});
}

/** Whether a process exists. */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

describe("BackgroundCommands", () => {
	it("runs a command in the background, keeps its output, and tells of its end", async () => {
		const { commands } = manager();
		const end = ended(commands);
		const started = commands.start(spec("echo one; echo two >&2; exit 3"));
		expect(started).toMatchObject({ id: "bg1", state: "running", command: "echo one; echo two >&2; exit 3" });
		expect(commands.running()).toBe(1);
		const finished = await end;
		expect(finished).toMatchObject({ id: "bg1", state: "exited", exitCode: 3, session: "s1" });
		expect(readFileSync(finished.log, "utf8")).toBe("one\ntwo\n");
		expect(commands.tail("bg1")).toBe("one\ntwo\n");
		expect(commands.running()).toBe(0);
		expect(commands.list().map((command) => command.id)).toEqual(["bg1"]);
	});

	it("gives the agent only the output it has not read, at most its end", async () => {
		const { commands } = manager();
		const end = ended(commands);
		commands.start(spec("printf 'a%.0s' $(seq 1 100); echo"));
		await end;
		expect(commands.readNew("bg1", 10)).toEqual({ text: "aaaaaaaaa\n", skipped: 91 });
		expect(commands.readNew("bg1", 10)).toEqual({ text: "", skipped: 0 });
	});

	it("waits until a command ends, or a time passes", async () => {
		const { commands } = manager();
		commands.start(spec("sleep 0.3"));
		expect(await commands.wait("bg1", 50)).toBe(false);
		expect(await commands.wait("bg1", 5000)).toBe(true);
		expect(commands.get("bg1")?.state).toBe("exited");
	});

	it("stops a command with everything it started, as one process group", async () => {
		const { commands, root } = manager();
		const pids = join(root, "pids");
		commands.start(spec(`sleep 30 & echo $! > ${pids}; sleep 30`));
		for (let tries = 0; !existsSync(pids) || !readFileSync(pids, "utf8").trim(); tries++) {
			if (tries > 100) throw new Error("the command never started its child");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		const child = Number(readFileSync(pids, "utf8"));
		expect(alive(child)).toBe(true);
		const stopped = await commands.stop("bg1", "you");
		expect(stopped).toMatchObject({ state: "stopped", stoppedBy: "you" });
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(alive(child)).toBe(false);
	});

	it("stops a command once its timeout passes", async () => {
		const { commands } = manager();
		const end = ended(commands);
		commands.start(spec("sleep 30"), 0.1);
		expect(await end).toMatchObject({ state: "stopped", stoppedBy: "timeout" });
		expect(stateText({ ...(commands.get("bg1") as BackgroundCommand), ended: 2000, started: 0 }, 0)).toBe(
			"stopped by its timeout after 2s",
		);
	});

	it("says why a command could not start", async () => {
		const { commands } = manager();
		const started = commands.start({ ...spec("true"), shell: { shell: "/no/such/shell", args: [] } });
		const command = started.state === "failed" ? started : await ended(commands);
		expect(command).toMatchObject({ state: "failed" });
		expect(command.error).toMatch(/ENOENT/);
	});

	it("runs a command in the foreground until it is moved to the background, where it runs on", async () => {
		const { commands } = manager();
		const seen: string[] = [];
		const run = commands.runForeground(spec("echo before; sleep 0.4; echo after"), {
			onData: (data) => seen.push(data.toString()),
		});
		expect(commands.list()).toEqual([]);
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(commands.hasForeground()).toBe(true);
		const end = ended(commands);
		expect(commands.moveForegroundToBackground().map((command) => command.id)).toEqual(["bg1"]);
		const moved = await run.moved;
		expect(moved).toMatchObject({ id: "bg1", moved: true, state: "running" });
		const finished = await end;
		expect(finished).toMatchObject({ id: "bg1", state: "exited", exitCode: 0 });
		expect(readFileSync(finished.log, "utf8")).toBe("before\nafter\n");
		// What it wrote after the move goes to the background, not to the tool that ran it.
		expect(seen.join("")).toBe("before\n");
		expect(await run.done).toEqual({ exitCode: 0 });
	});

	it("runs a foreground command to its end as pi's shell does, with its timeout and abort", async () => {
		const { commands } = manager();
		expect(await commands.runForeground(spec("exit 4"), { onData: () => {} }).done).toEqual({ exitCode: 4 });
		await expect(commands.runForeground(spec("sleep 5"), { onData: () => {}, timeout: 0.1 }).done).rejects.toThrow(
			"timeout:0.1",
		);
		const abort = new AbortController();
		const aborted = commands.runForeground(spec("sleep 5"), { onData: () => {}, signal: abort.signal });
		abort.abort();
		await expect(aborted.done).rejects.toThrow("aborted");
		expect(commands.list()).toEqual([]);
		expect(commands.moveForegroundToBackground()).toEqual([]);
	});

	it("forgets the oldest of the commands that ended, beyond the latest 50", async () => {
		const { commands } = manager();
		for (let index = 0; index < 52; index++) {
			const end = ended(commands);
			commands.start(spec("true"));
			await end;
		}
		const ids = commands.list().map((command) => command.id);
		expect(ids).toHaveLength(50);
		expect(ids.at(-1)).toBe("bg3");
		expect(commands.get("bg1")).toBeUndefined();
	});

	it("removes the logs of agents that are gone", () => {
		const root = mkdtempSync("/tmp/castro-bg-");
		roots.push(root);
		mkdirSync(join(root, "999999999"));
		mkdirSync(join(root, String(process.pid)));
		managers.push(new BackgroundCommands(root, { pid: 1 }));
		expect(existsSync(join(root, "999999999"))).toBe(false);
		expect(existsSync(join(root, String(process.pid)))).toBe(true);
	});
});

describe("describing background commands", () => {
	const command: BackgroundCommand = {
		id: "bg2",
		command: "npm run check",
		cwd: "/tmp",
		started: 0,
		ended: 292_000,
		state: "exited",
		exitCode: 1,
		log: "/tmp/bg2.log",
		size: 0,
		moved: true,
	};

	it("says how a command stands", () => {
		expect(duration(4000)).toBe("4s");
		expect(duration(292_000)).toBe("4m 52s");
		expect(duration(3_900_000)).toBe("1h 05m");
		expect(stateText(command, 0)).toBe("exited with code 1 after 4m 52s");
		expect(stateText({ ...command, state: "running", ended: undefined }, 10_000)).toBe("running for 10s");
		expect(stateText({ ...command, state: "stopped", stoppedBy: "you" }, 0)).toBe("stopped by the user after 4m 52s");
		expect(describeCommand({ ...command, pid: 4242 }, 0)).toBe(
			"bg2: exited with code 1 after 4m 52s, moved from the foreground: $ npm run check",
		);
		expect(describeCommand({ ...command, state: "running", ended: undefined, moved: false, pid: 4242 }, 10_000)).toBe(
			"bg2: running for 10s, process 4242: $ npm run check",
		);
	});

	it("shows output as plain text, as a terminal would leave its lines", () => {
		expect(plainOutput("\x1b[32mok\x1b[0m\nprogress 10%\rprogress 100%\r\ndone\x07\n")).toBe(
			"ok\nprogress 100%\ndone\n",
		);
		expect(lastLines("a\nb\nc\n\n", 2)).toBe("b\nc");
	});
});
