// The agent's debug tool, with Castro installed as you would install it: it attaches the debugger of the editor server
// it starts to a running Node app, sets a probe and waits for its hits; outside herdr, it says runs need herdr. The
// debugger itself is in test/nvim/debug.test.ts.
import { spawn } from "node:child_process";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, inject } from "vitest";
import { DEBUG_TOOLS } from "../support/search-tools.ts";
import { seedTools } from "../support/seed-editor-plugins.ts";
import { castroPackage, install, test } from "./installed.ts";
import { scriptedModel } from "./scripted-model.ts";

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
			stdio: "ignore",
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
			const result = await sandbox.exec(castro, [...model.args, "--mode", "json", "-p", "Why is the total off?"], {
				env: { ...env, ...model.env },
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
			expect(told).toContain(`Probe p1 hit 1 of 2 at orders.js:${line} in global.total`);
			expect(told).toContain("order = {");
			expect(answers[3]).toMatchObject({ error: true, text: expect.stringContaining("Runs need herdr") });
		} finally {
			app.kill("SIGKILL");
		}
	});
});
