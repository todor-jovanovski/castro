// Smoke tests on the built package (ADR-0014): they load every lazily loaded file, the themes and the HTML export
// templates, and run sessions with pi's scripted test model. They gate every pi upgrade.
import { spawn } from "node:child_process";
import { globSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, inject } from "vitest";
import { test } from "../pi/fixtures.ts";
import { scriptedModel, TEST_EXTENSION } from "../pi/scripted-model.ts";

const castroPackage = inject("castroPackage");
const piDir = join(castroPackage, "pi");
const chunksDir = join(piDir, "dist", "bundle", "chunks");

interface AgentEvent {
	type: string;
	toolName?: string;
	isError?: boolean;
	result?: { content: { type: string; text?: string }[] };
	message?: { role: string; content: { type: string; text?: string }[] };
}

function events(stdout: string): AgentEvent[] {
	return stdout
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as AgentEvent);
}

function assistantText(stdout: string): string {
	return events(stdout)
		.filter((event) => event.type === "message_end" && event.message?.role === "assistant")
		.flatMap((event) => event.message?.content ?? [])
		.map((block) => block.text ?? "")
		.join("");
}

describe("the built castro", () => {
	test("names itself castro and keeps its settings in ~/.castro", async ({ sandbox }) => {
		const help = await sandbox.run(["--help"]);
		expect(help.status).toBe(0);
		expect(help.stdout).toContain("castro [options]");
		expect(help.stdout).toContain("CASTRO_CODING_AGENT_DIR");
		// pi's help, with Castro's own commands in place of pi's update.
		expect(help.stdout).toContain("castro rollback");
		expect(help.stdout).not.toContain("Update pi,");
		expect(readdirSync(sandbox.agentDir)).toContain("auth.json");
	});

	test("runs a session with pi's scripted test model", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [{ text: "Hello from the scripted model." }]);
		const result = await sandbox.run([...model.args, "--mode", "json", "-p", "Say hello"], { env: model.env });
		expect(result.status, result.stderr).toBe(0);
		expect(assistantText(result.stdout)).toBe("Hello from the scripted model.");
		expect(globSync("sessions/**/*.jsonl", { cwd: sandbox.agentDir })).toHaveLength(1);
	});

	test("runs codemode scripts in its worker", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "codemode", arguments: { code: "return 6 * 7" } }] },
			{ text: "Done." },
		]);
		const result = await sandbox.run([...model.args, "--tools", "codemode", "--mode", "json", "-p", "Multiply"], {
			env: model.env,
		});
		expect(result.status, result.stderr).toBe(0);
		const codemode = events(result.stdout).find((event) => event.type === "tool_execution_end");
		expect(codemode).toMatchObject({ toolName: "codemode", isError: false });
		expect(codemode?.result?.content.map((block) => block.text)).toContain("42");
	});

	test("exports a session with the HTML templates", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [{ text: "Something worth exporting." }]);
		const session = await sandbox.run([...model.args, "-p", "Say something"], { env: model.env });
		expect(session.status, session.stderr).toBe(0);
		const [sessionFile] = globSync("sessions/**/*.jsonl", { cwd: sandbox.agentDir });
		if (!sessionFile) throw new Error("The session left no session file");
		const output = join(sandbox.root, "session.html");
		const result = await sandbox.run(["--export", join(sandbox.agentDir, sessionFile), output]);
		expect(result.status, result.stderr).toBe(0);
		const html = readFileSync(output, "utf8");
		const sessionData = /<script id="session-data" type="application\/json">([^<]*)<\/script>/.exec(html)?.[1] ?? "";
		expect(Buffer.from(sessionData, "base64").toString()).toContain("Something worth exporting.");
		// The page holds every template file. (pi fills the templates with String.replace, which reads the `$&` in
		// highlight.js as the match, so a {{HIGHLIGHT_JS}} lands inside one of its regular expressions.)
		const templates = join(piDir, "dist", "core", "export-html");
		for (const file of [
			"template.js",
			"vendor/marked.min.js",
			"vendor/marked-cjk-friendly.min.js",
			"vendor/highlight.min.js",
		]) {
			expect(html, file).toContain(readFileSync(join(templates, file), "utf8").slice(0, 500));
		}
		expect(html).not.toMatch(/\{\{(CSS|THEME_VARS|BODY_BG|JS|SESSION_DATA|MARKED_JS|MARKED_CJK_FRIENDLY_JS)\}\}/);
	});

	test("finds pi-tui's native helper, with which Ctrl+V pastes images and reads the clipboard", async ({ sandbox }) => {
		const results = join(sandbox.root, "results.jsonl");
		const model = scriptedModel(sandbox, [{ text: "Done." }]);
		const result = await sandbox.run([...model.args, "--mode", "json", "-p", "Say hello"], {
			env: { ...model.env, CASTRO_TEST_PROBE: "native", CASTRO_TEST_RESULTS: results },
		});
		expect(result.status, result.stderr).toBe(0);
		const [probe] = readFileSync(results, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(probe).toEqual({ probe: "native", getImage: "function", getText: "function" });
		for (const arch of ["arm64", "x64"]) {
			const helper = join(piDir, "dist", "bundle", "native", "darwin", "prebuilds", `darwin-${arch}`);
			expect(readdirSync(helper)).toEqual(["darwin-platform.node"]);
		}
	});

	test("loads the dark and light themes in its interactive mode", async ({ sandbox }) => {
		const results = join(sandbox.root, "results.jsonl");
		const terminal = sandbox.startTerminal(["-e", TEST_EXTENSION], {
			env: { CASTRO_TEST_PROBE: "themes", CASTRO_TEST_RESULTS: results },
		});
		try {
			const exit = await terminal.waitForExit();
			expect(exit.exitCode, terminal.screen()).toBe(0);
		} finally {
			terminal.dispose();
		}
		const [probe] = readFileSync(results, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(probe.available).toEqual(expect.arrayContaining(["dark", "light"]));
		expect(probe.loaded).toEqual({ dark: true, light: true });
	});
});

describe("the bundle's lazily loaded files", () => {
	// pi's build script names its lazily loaded files without esbuild's content hash: the login flows, Bedrock, and the
	// image resize and codemode workers.
	const lazyFiles = readdirSync(chunksDir).filter((name) => !/-[A-Z0-9]{8}\.js$/.test(name));
	const modules = lazyFiles.filter((name) => !name.endsWith("-worker.js"));

	test("include the login flows, Bedrock and the workers", () => {
		expect(lazyFiles).toEqual(
			expect.arrayContaining([
				"anthropic.js",
				"openai-codex.js",
				"github-copilot.js",
				"bedrock-converse-stream.js",
				"image-resize-worker.js",
				"codemode-worker.js",
			]),
		);
	});

	test("load in a process of their own", async () => {
		const script = `
			for (const name of ${JSON.stringify(modules)}) {
				const loaded = await import(${JSON.stringify(`${chunksDir}/`)} + name);
				if (Object.keys(loaded).length === 0) throw new Error(name + " exports nothing");
			}`;
		const child = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: castroPackage });
		let stderr = "";
		child.stderr.setEncoding("utf8").on("data", (data: string) => {
			stderr += data;
		});
		const status = await new Promise((resolve) => child.on("close", resolve));
		expect(status, stderr).toBe(0);
	});

	test("include an image resize worker that resizes with Photon", async () => {
		const image = readFileSync(join(piDir, "dist", "modes", "interactive", "assets", "clankolas.png"));
		const worker = new Worker(join(chunksDir, "image-resize-worker.js"));
		try {
			const response = await new Promise<{ type: string; result?: { width: number; height: number } }>(
				(resolve, reject) => {
					worker.once("message", resolve);
					worker.once("error", reject);
					worker.postMessage({
						inputBytes: new Uint8Array(image),
						mimeType: "image/png",
						options: { maxWidth: 32, maxHeight: 32 },
					});
				},
			);
			expect(response.type).toBe("pi:image-resize-response");
			expect(response.result?.width).toBeLessThanOrEqual(32);
			expect(response.result?.height).toBeLessThanOrEqual(32);
		} finally {
			await worker.terminate();
		}
	});
});
