// Runs in herdr, with castro installed as you would have it (the spec's "Running and debugging"): each in its pane in the
// herdr workspace's runs tab, ready when it says so, restarted by the shortcut or by r once it ended, stopped, and
// forgotten once its pane closes; an agent's runs tool, whose run's end reaches the agent as a message; and its debug
// tool, attached to a run it started.
import { copyFileSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, describe, expect, inject } from "vitest";
import { HerdrApi } from "../../src/herdr/api.ts";
import type { RunConfiguration } from "../../src/runs/configuration.ts";
import type { RunRecord } from "../../src/runs/records.ts";
import { liveRuns, type RunsContext, startRun, stopRun, waitFor } from "../../src/runs/runs.ts";
import { TEST_EXTENSION } from "../pi/scripted-model.ts";
import { TestHerdr } from "../support/herdr.ts";
import { DEBUG_TOOLS } from "../support/search-tools.ts";
import { seedTools } from "../support/seed-editor-plugins.ts";
import { castroTest, installCastro } from "./fixtures.ts";
import { inEditor, invoke, newWorkspace, panes, serverOf, tabs } from "./herdr-session.ts";

function socketOf(herdr: TestHerdr): string {
	return join(herdr.home, ".config", "herdr", "sessions", herdr.session, "herdr.sock");
}

/** Runs as an agent in the test's herdr would start them, keeping their folders in herdr's home, as castro there does. */
function runsContext(herdr: TestHerdr, workspace: string, folder: string): RunsContext {
	return {
		api: new HerdrApi(socketOf(herdr)),
		place: { session: socketOf(herdr), workspace, root: folder },
		env: herdr.env,
		shell: { shell: "/bin/sh", args: ["-c"] },
		by: "agent",
		agent: { pid: process.pid },
		root: join(herdr.home, ".castro", "runs"),
	};
}

function configuration(name: string, command: string, folder: string, extra: Partial<RunConfiguration> = {}) {
	return { name, source: "the test", command, cwd: folder, env: {}, after: [], ...extra } satisfies RunConfiguration;
}

const ready = (dir: string) => waitFor(dir, (record) => !!record.readyAt, 60_000);
const ended = (dir: string) => waitFor(dir, (record) => !!record.ended, 60_000);

describe("runs in herdr", () => {
	castroTest(
		"start in panes of the runs tab, say when each is ready, and restart from the shortcut, by r and by the agent",
		async ({ herdr }) => {
			const { workspace, pane: rootPane, folder } = await newWorkspace(herdr, "project");
			const context = runsContext(herdr, workspace, folder);

			const server = await startRun(
				context,
				configuration("server", "echo 'Server listening on 4000'; exec sleep 600", folder),
				"start",
			);
			expect(server.already).toBe(false);
			expect((await ready(server.run.dir)).state).toBe("ready");
			const runsTab = (await tabs(herdr, workspace)).find((tab) => tab.label === "runs");
			expect(runsTab?.focused).toBe(false);
			// The run's pane opened unfocused, so you stay where you were.
			expect((await panes(herdr, workspace)).find((pane) => pane.focused)?.pane_id).toBe(rootPane);

			const worker = await startRun(
				context,
				configuration("worker", "echo working; exec sleep 600", folder, { ready: { log: "^working$" } }),
				"start",
			);
			await ready(worker.run.dir);
			const inRunsTab = (await panes(herdr, workspace)).filter((pane) => pane.tab_id === runsTab?.tab_id);
			expect(inRunsTab.map((pane) => pane.pane_id).sort()).toEqual(
				[server.run.record.pane, worker.run.record.pane].sort(),
			);

			// Starting one that runs leaves it as it is.
			const again = await startRun(context, configuration("server", "exec sleep 600", folder), "start");
			expect(again).toMatchObject({ already: true, run: { record: { generation: 1 } } });

			// The shortcut restarts the run in the focused pane.
			await herdr.cli("tab", "focus", runsTab?.tab_id ?? "");
			await context.api.request("pane.focus", { pane_id: server.run.record.pane });
			await invoke(herdr, "restart-run");
			const restarted = await waitFor(server.run.dir, (record) => record.generation === 2 && !!record.readyAt, 60_000);
			expect(restarted.request.by).toBe("you");

			// Stopped, its pane stays and says how it ended; r runs it again.
			const stopped = await stopRun(context, worker.run);
			expect(stopped).toMatchObject({ state: "stopped", stoppedBy: "agent" });
			await waitForScreen(herdr, worker.run.record.pane, "stopped by the agent");
			await herdr.cli("pane", "send-text", worker.run.record.pane ?? "", "r");
			const again2 = await waitFor(worker.run.dir, (record) => record.generation === 2 && !!record.readyAt, 60_000);
			expect(again2.request.by).toBe("you");

			// One that ends on its own says how, and the agent's restart runs it again in its pane.
			const once = await startRun(context, configuration("once", "echo done; exit 3", folder), "start");
			expect(await ended(once.run.dir)).toMatchObject({ state: "exited", exitCode: 3 });
			await waitForScreen(herdr, once.run.record.pane, "exited with code 3");
			const rerun = await startRun(context, configuration("once", "echo again; exit 0", folder), "restart");
			const rerunEnded = await waitFor(rerun.run.dir, (record) => record.generation === 2 && !!record.ended, 60_000);
			expect(rerunEnded).toMatchObject({ exitCode: 0, pane: once.run.record.pane });
			expect(readFileSync(rerun.run.record.log, "utf8")).toContain("again");
			expect(readFileSync(rerun.run.record.previousLog ?? "", "utf8")).toContain("done");

			// Closing its pane ends the run and forgets it.
			await herdr.cli("pane", "close", server.run.record.pane ?? "");
			await expectSoon(async () =>
				(await liveRuns(context)).map((run) => run.record.name).includes("server") ? undefined : true,
			);
		},
	);
});

async function waitForScreen(herdr: TestHerdr, pane: string | undefined, text: string): Promise<void> {
	await expectSoon(async () => {
		const screen = await herdr.cliText("pane", "read", pane ?? "", "--source", "recent-unwrapped", "--lines", "40");
		return screen.includes(text) ? true : undefined;
	}, `"${text}" in ${pane}`);
}

async function expectSoon(check: () => Promise<true | undefined>, what = "the check"): Promise<void> {
	const deadline = Date.now() + 60_000;
	while ((await check()) === undefined) {
		if (Date.now() > deadline) throw new Error(`${what} never held`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

/** A herdr with castro installed, whose agents answer with the scripted model. */
const agentTest = base.extend<{ herdr: TestHerdr; script: (steps: unknown[]) => void }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	herdr: async ({}, use) => {
		const herdr = await TestHerdr.start({
			CASTRO_TEST_SCRIPT: "/dev/null",
			PI_OFFLINE: "1",
			PI_TELEMETRY: "0",
		});
		try {
			await installCastro(herdr);
			const agentDir = join(herdr.home, ".castro", "agent");
			mkdirSync(join(agentDir, "extensions"), { recursive: true });
			copyFileSync(TEST_EXTENSION, join(agentDir, "extensions", "castro-test.ts"));
			writeFileSync(
				join(agentDir, "auth.json"),
				JSON.stringify({ "castro-test": { type: "api_key", key: "scripted" } }),
			);
			await use(herdr);
		} finally {
			await herdr.stop();
		}
	},
	script: async ({ herdr }, use) => {
		await use((steps) => {
			const file = join(herdr.root, "script.json");
			writeFileSync(file, JSON.stringify(steps));
			herdr.env.CASTRO_TEST_SCRIPT = file;
		});
	},
});

describe("the agent's runs tool", () => {
	agentTest(
		"starts a run from the run file, and the run's end reaches the agent as a message",
		async ({ herdr, script }) => {
			const { workspace, pane, folder } = await newWorkspace(herdr, "project");
			mkdirSync(join(folder, ".castro"), { recursive: true });
			writeFileSync(join(folder, ".castro", "runs.toml"), '[runs.once]\ncommand = "sleep 2; echo bye; exit 2"\n');
			script([
				{ toolCalls: [{ name: "runs", arguments: { action: "start", name: "once" } }] },
				{ text: "Started it." },
				{ text: "It ended." },
			]);
			await herdr.cli(
				"pane",
				"run",
				pane,
				`CASTRO_TEST_SCRIPT=${herdr.env.CASTRO_TEST_SCRIPT} castro --model castro-test/scripted`,
			);
			await expectSoon(async () => ((await paneAgent(herdr, pane)) === "castro" ? true : undefined), "castro");
			await herdr.cli("agent", "wait", pane, "--until", "idle", "--timeout", "60000");
			await herdr.cli("pane", "send-text", pane, "Start it");
			await herdr.cli("pane", "send-keys", pane, "enter");
			const castroLog = join(herdr.home, ".castro", "logs", "castro.log");
			await expectSoon(async () => {
				try {
					return readFileSync(castroLog, "utf8").includes("once exited with code 2") ? true : undefined;
				} catch {
					return undefined;
				}
			}, "the run's end in Castro's log");
			await expectSoon(async () => {
				const screen = await herdr.cliText("pane", "read", pane, "--source", "recent-unwrapped", "--lines", "60");
				return screen.includes("It ended.") ? true : undefined;
			}, "the agent's answer to the run's end");
			const runsTab = (await tabs(herdr, workspace)).find((tab) => tab.label === "runs");
			expect(runsTab).toBeDefined();
			const record = await findRecord(herdr, "once");
			expect(record).toMatchObject({ state: "exited", exitCode: 2, request: { by: "agent" } });
			rmSync(join(folder, ".castro"), { recursive: true, force: true });
		},
	);
});

describe("the agent's debug tool", () => {
	agentTest("attaches to a run the agent started, and records a probe's hit there", async ({ herdr, script }) => {
		await seedTools(herdr.home, inject("castroPackage"), DEBUG_TOOLS);
		const { pane, folder } = await newWorkspace(herdr, "project");
		const app = join(import.meta.dirname, "..", "fixtures", "debug", "node", "orders.js");
		copyFileSync(app, join(folder, "orders.js"));
		mkdirSync(join(folder, ".castro"), { recursive: true });
		writeFileSync(
			join(folder, ".castro", "runs.toml"),
			`[runs.orders]\ncommand = "'${inject("nodeProgram")}' orders.js"\nready = "order 1 "\n`,
		);
		const text = "const discount = order.id % 3 === 0 ? 0.1 : 0;";
		const line =
			readFileSync(app, "utf8")
				.split("\n")
				.findIndex((each) => each.includes(text)) + 1;
		script([
			// list starts the workspace's editor server, and the question holds the agent while the test has nvim-dap log
			// each message, for a failure seen only on CI.
			{ toolCalls: [{ name: "debug", arguments: { action: "list" } }] },
			{ toolCalls: [{ name: "castro_test_ask", arguments: {} }] },
			{ toolCalls: [{ name: "runs", arguments: { action: "start", name: "orders" } }] },
			{ toolCalls: [{ name: "runs", arguments: { action: "wait", name: "orders" } }] },
			{ toolCalls: [{ name: "debug", arguments: { action: "attach", run: "orders" } }] },
			{ toolCalls: [{ name: "debug", arguments: { action: "probe", file: "orders.js", line, text, hits: 1 } }] },
			// The hit comes in the probe's answer or the wait's, as soon as it comes, which on a Mac busy with the other
			// tests can take js-debug some seconds.
			{ toolCalls: [{ name: "debug", arguments: { action: "wait", timeout: 20 } }] },
			{ text: "Found it." },
		]);
		await herdr.cli(
			"pane",
			"run",
			pane,
			`CASTRO_TEST_SCRIPT=${herdr.env.CASTRO_TEST_SCRIPT} castro --model castro-test/scripted`,
		);
		await expectSoon(async () => ((await paneAgent(herdr, pane)) === "castro" ? true : undefined), "castro");
		await herdr.cli("agent", "wait", pane, "--until", "idle", "--timeout", "60000");
		await herdr.cli("pane", "send-text", pane, "Why is the total off?");
		await herdr.cli("pane", "send-keys", pane, "enter");
		await herdr.cli("agent", "wait", pane, "--until", "blocked", "--timeout", "60000");
		await inEditor(serverOf(herdr, folder).socket, "require('dap.log').set_level('DEBUG')");
		await herdr.cli("pane", "send-keys", pane, "enter");
		await expectSoon(async () => {
			const screen = await herdr.cliText("pane", "read", pane, "--source", "recent-unwrapped", "--lines", "60");
			return screen.includes("Found it.") ? true : undefined;
		}, "the agent's answer");
		const sessions = globSync("**/*.jsonl", { cwd: join(herdr.home, ".castro", "agent", "sessions") });
		const told = sessions
			.map((file) => readFileSync(join(herdr.home, ".castro", "agent", "sessions", file), "utf8"))
			.join("\n");
		// nvim-dap's log, for a failure seen only on CI, without the app's output, ten lines a second, and the hundreds of
		// Node's own scripts js-debug says it loaded.
		const noise = (entry: string) =>
			/event = "loadedSource"/.test(entry) ||
			(/event = "output"/.test(entry) && /category = "std(out|err)"/.test(entry));
		const dapLog = globSync("**/dap.log", { cwd: join(herdr.home, ".castro") })
			.map((file) =>
				readFileSync(join(herdr.home, ".castro", file), "utf8")
					.split(/^(?=\[[A-Z]+\] )/m)
					.filter((entry) => !noise(entry))
					.join("")
					.slice(-40_000),
			)
			.join("\n");
		// The app's last lines, which stop when it stays paused.
		const runs = join(herdr.home, ".castro", "runs");
		const output = globSync("**/output.log", { cwd: runs })
			.map((file) => readFileSync(join(runs, file), "utf8").trimEnd().split("\n").slice(-3).join("\n"))
			.join("\n");
		const results = told
			.split("\n")
			.filter((each) => each.startsWith("{"))
			.flatMap((each) => {
				const { message } = JSON.parse(each) as {
					message?: { role: string; toolName?: string; content?: { text?: string }[]; timestamp?: number };
				};
				if (message?.role !== "toolResult") return [];
				const text = message.content?.map((part) => part.text ?? "").join("");
				return [`${new Date(message.timestamp ?? 0).toISOString()} ${message.toolName}: ${text}`];
			})
			.join("\n");
		expect(results).toContain("orders: process");
		expect(results, `The app's last lines:\n${output}\nnvim-dap's log:\n${dapLog}`).toContain(
			`Probe p1 hit 1 of 1 at orders.js:${line}`,
		);
		rmSync(join(folder, ".castro"), { recursive: true, force: true });
	});
});

async function paneAgent(herdr: TestHerdr, pane: string): Promise<string | undefined> {
	return (await herdr.cli<{ pane: { agent?: string } }>("pane", "get", pane)).pane.agent;
}

async function findRecord(herdr: TestHerdr, name: string): Promise<RunRecord | undefined> {
	const { allLiveRecords } = await import("../../src/runs/records.ts");
	return allLiveRecords(join(herdr.home, ".castro", "runs")).find(({ record }) => record.name === name)?.record;
}
