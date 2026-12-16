// The agent's debug tool, with Castro installed as you would install it: it attaches the debugger of the editor server
// it starts to a running Node app, sets a probe and waits for its hits; outside herdr, it says runs need herdr; and it
// runs tests under the debugger, with the probes set before them, one of them moved to the background, where the
// debugger follows it to its end, and stops one whose editor server stops. The debugger itself is in
// test/nvim/debug.test.ts.
import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, inject } from "vitest";
import { editorServerPaths, readRecord } from "../../src/editor/server.ts";
import { workspaceOf } from "../../src/editor/workspace.ts";
import { dapLogs } from "../support/dap-log.ts";
import { STARTUP_MS } from "../support/sandbox.ts";
import { DEBUG_TOOLS } from "../support/search-tools.ts";
import { seedTools } from "../support/seed-editor-plugins.ts";
import { TerminalSession } from "../support/terminal.ts";
import { castroPackage, install, test } from "./installed.ts";
import { scriptedModel } from "./scripted-model.ts";

/** Ctrl+Option+B as the Kitty keyboard protocol reports it, as WezTerm sends it with Castro's keys. */
const MOVE_TO_BACKGROUND = "\x1b[98;7u";

describe("the debug tool", () => {
	test("attaches to a Node app, probes a line, and waits for its hits", async ({ sandbox }) => {
		const env = await install(sandbox);
		await seedTools(sandbox.home, castroPackage, DEBUG_TOOLS);
		cpSync(join(import.meta.dirname, "..", "fixtures", "debug", "node", "orders.js"), join(sandbox.cwd, "orders.js"));
		const lines = readFileSync(join(sandbox.cwd, "orders.js"), "utf8").split("\n");
		const text = "const discount = order.id % 3 === 0 ? 0.1 : 0;";
		const line = lines.findIndex((each) => each.includes(text)) + 1;
		const app = spawn(inject("nodeProgram"), ["orders.js"], {
			cwd: sandbox.cwd,
			env: { ...process.env, NODE_OPTIONS: "--inspect-port=0" },
			stdio: ["ignore", "pipe", "ignore"],
		});
		let printed = "";
		app.stdout?.on("data", (chunk) => {
			printed += chunk;
		});
		const pid = Number(app.pid);
		try {
			const model = scriptedModel(sandbox, [
				{ toolCalls: [{ name: "debug", arguments: { action: "attach", pid } }] },
				{ toolCalls: [{ name: "debug", arguments: { action: "probe", file: "orders.js", line, text, hits: 2 } }] },
				{ toolCalls: [{ name: "debug", arguments: { action: "wait", timeout: 60 } }] },
				{ toolCalls: [{ name: "debug", arguments: { action: "attach", run: "npm:dev" } }] },
				{ text: "Done." },
			]);
			const castro = join(sandbox.home, ".local", "bin", "castro");
			// nvim-dap logs every message, for a failure seen only on CI.
			const result = await sandbox.exec(castro, [...model.args, "--mode", "json", "-p", "Why is the total off?"], {
				env: { ...env, ...model.env, CASTRO_DAP_LOG_LEVEL: "DEBUG" },
				timeoutMs: 120_000,
			});
			expect(result.status, result.stderr).toBe(0);
			const answers = result.stdout
				.split("\n")
				.filter((each) => each.trim())
				.map((each) => JSON.parse(each))
				.filter((event) => event.type === "tool_execution_end")
				.map((event) => ({ error: event.isError, text: JSON.stringify(event.result) }));
			expect(answers[0]).toMatchObject({
				error: false,
				text: expect.stringContaining(`process ${pid} (Node) attached`),
			});
			expect(answers[1]).toMatchObject({ error: false, text: expect.stringContaining(`Probe p1 orders.js:${line}`) });
			// The hits come in the answer of wait, or of the probe itself when they come at once, ten a second.
			const told = `${answers[1]?.text}${answers[2]?.text}`;
			const lastOrders = printed.trimEnd().split("\n").slice(-3).join("\n");
			expect(
				told,
				`The app's last lines:\n${lastOrders}\nnvim-dap's log:\n${dapLogs(join(sandbox.home, ".castro"))}`,
			).toContain(`Probe p1 hit 1 of 2 at orders.js:${line} in global.total`);
			expect(told).toContain("order = {");
			expect(answers[3]).toMatchObject({ error: true, text: expect.stringContaining("Runs need herdr") });
		} finally {
			app.kill("SIGKILL");
		}
	});

	test("runs a test under the debugger, answering with its output and its probe's hits", async ({ sandbox }) => {
		const env = await install(sandbox);
		await seedTools(sandbox.home, castroPackage, DEBUG_TOOLS);
		cpSync(
			join(import.meta.dirname, "..", "fixtures", "debug", "node-tests", "orders.test.js"),
			join(sandbox.cwd, "orders.test.js"),
		);
		const lines = readFileSync(join(sandbox.cwd, "orders.test.js"), "utf8").split("\n");
		const text = "const sum = lines.reduce((a, b) => a + b, 0);";
		const line = lines.findIndex((each) => each.includes(text)) + 1;
		const node = inject("nodeProgram");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "debug", arguments: { action: "probe", file: "orders.test.js", line, text } }] },
			{ toolCalls: [{ name: "debug", arguments: { action: "run", command: `'${node}' --test orders.test.js` } }] },
			{ toolCalls: [{ name: "debug", arguments: { action: "run", command: `'${node}' --test missing.test.js` } }] },
			{ text: "Done." },
		]);
		const castro = join(sandbox.home, ".local", "bin", "castro");
		const result = await sandbox.exec(castro, [...model.args, "--mode", "json", "-p", "Is the total right?"], {
			env: { ...env, ...model.env },
			timeoutMs: 120_000,
		});
		expect(result.status, result.stderr).toBe(0);
		const answers = result.stdout
			.split("\n")
			.filter((each) => each.trim())
			.map((each) => JSON.parse(each))
			.filter((event) => event.type === "tool_execution_end")
			.map((event) => ({
				error: event.isError as boolean,
				text: (event.result?.content ?? [])
					.map((part: { text?: string }) => part.text ?? "")
					.join("")
					.concat(typeof event.result === "string" ? event.result : ""),
			}));
		expect(answers[0]).toMatchObject({ error: false, text: expect.stringContaining("no debugger is attached yet") });
		const ran = answers[1]?.text ?? "";
		expect(answers[1]?.error, ran).toBe(false);
		expect(ran).toContain("✔ total adds the lines");
		expect(ran).toMatch(/The debugger followed 1 Node process \(orders\.test\.js \[\d+\]\)\./);
		expect(ran).toContain(`While it ran:\nProbe p1 hit 1 of 5 at orders.test.js:${line} in global.total`);
		expect(ran).toContain("lines = [3, 4]");
		// What the debugger made Node print is left out.
		expect(ran).not.toContain("js-debug bootloader");
		expect(ran).not.toContain("Debugger attached.");
		// A command that fails says so, as in bash, and what the debugger followed.
		expect(answers[2]?.text).toContain("Command exited with code 1");
		expect(answers[2]?.text).toContain("The debugger found no process in the command to follow.");
	});

	test("stops a command under the debugger whose editor server stops, as its test hosts would wait for it", async ({
		sandbox,
	}) => {
		const env = await install(sandbox);
		await seedTools(sandbox.home, castroPackage, DEBUG_TOOLS);
		writeFileSync(
			join(sandbox.cwd, "waits.js"),
			'require("node:fs").writeFileSync("started", "");\nsetTimeout(() => {}, 120_000);\n',
		);
		const node = inject("nodeProgram");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "debug", arguments: { action: "run", command: `'${node}' waits.js` } }] },
			{ text: "Done." },
		]);
		const castro = join(sandbox.home, ".local", "bin", "castro");
		const running = sandbox.exec(castro, [...model.args, "--mode", "json", "-p", "Run it"], {
			env: { ...env, ...model.env },
			timeoutMs: 120_000,
		});
		// Once the command runs, its editor server crashes.
		const deadline = Date.now() + 90_000;
		while (!existsSync(join(sandbox.cwd, "started"))) {
			if (Date.now() > deadline) throw new Error("The command did not start");
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
		const record = readRecord(editorServerPaths(workspaceOf(sandbox.cwd, sandbox.home).root, sandbox.home).record);
		process.kill(Number(record?.pid), "SIGKILL");
		const result = await running;
		expect(result.status, result.stderr).toBe(0);
		const ran = result.stdout
			.split("\n")
			.filter((each) => each.trim())
			.map((each) => JSON.parse(each))
			.find((event) => event.type === "tool_execution_end");
		expect(JSON.stringify(ran?.result)).toContain(
			"which ran under the debugger: the editor server stopped, so the debugger no longer follows it",
		);
	});

	test("moves a command under the debugger to the background, where the debugger follows it to its end", async ({
		sandbox,
	}) => {
		const env = await install(sandbox);
		await seedTools(sandbox.home, castroPackage, DEBUG_TOOLS);
		const text = "const sum = lines.reduce((a, b) => a + b, 0);";
		writeFileSync(
			join(sandbox.cwd, "slow.js"),
			[
				"function total(lines) {",
				`\t${text}`,
				"\treturn sum;",
				"}",
				'setTimeout(() => console.log("total", total([3, 4])), 5000);',
				"",
			].join("\n"),
		);
		const node = inject("nodeProgram");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "debug", arguments: { action: "probe", file: "slow.js", line: 2, text, hits: 1 } }] },
			{ toolCalls: [{ name: "debug", arguments: { action: "run", command: `'${node}' slow.js` } }] },
			{ text: "Moved it." },
			{ text: "Noted." },
			{ text: "Noted again." },
		]);
		// The installed castro, whose editor servers run from its own install.
		const castro = join(sandbox.home, ".local", "bin", "castro");
		const agent = TerminalSession.start(castro, model.args, { cwd: sandbox.cwd, env: { ...env, ...model.env } });
		try {
			await agent.waitForScreen("ctx", STARTUP_MS);
			agent.write("Debug it\r");
			// The command starts once the editor server, which starts with the call, has js-debug running, which took over
			// 26 s on CI's Intel Mac while the rest of the suite ran.
			await agent.waitForScreen("moves the command to the background", 90_000);
			agent.write(MOVE_TO_BACKGROUND);
			await agent.waitForScreen("Moved it.", 30_000);
			// The probe's hit, after the call answered, and the command's end each reach the agent as a message.
			await agent.waitForScreen(/◇ debug p1 hit/, 30_000);
			await agent.waitForScreen("✓ bg1 exited with code 0", 30_000);
			await agent.waitForScreen("Noted again.", 30_000);
		} finally {
			agent.dispose();
		}
	});
});
