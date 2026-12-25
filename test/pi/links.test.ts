import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, inject } from "vitest";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

test("file references are castro: links, in the agent's text, tool headers and tool output", async ({ sandbox }) => {
	// pi's grep runs the ripgrep in its bin folder, which an installed Castro links to its own.
	const bin = join(sandbox.agentDir, "bin");
	mkdirSync(bin, { recursive: true });
	for (const program of inject("searchTools")) symlinkSync(program, join(bin, basename(program)));
	mkdirSync(join(sandbox.cwd, "src"));
	writeFileSync(
		join(sandbox.cwd, "src", "app.ts"),
		"const first = 1;\nconst second = first + 1;\nconst third = 3;\nconst fourth = 4;\n",
	);
	const model = scriptedModel(sandbox, [
		{ toolCalls: [{ name: "read", arguments: { path: "src/app.ts", offset: 3 } }] },
		{ toolCalls: [{ name: "grep", arguments: { pattern: "= 1;", path: "src" } }] },
		{
			toolCalls: [
				{
					name: "edit",
					arguments: { path: "src/app.ts", edits: [{ oldText: "const fourth = 4;", newText: "const fourth = 40;" }] },
				},
			],
		},
		{ text: "See `src/app.ts:2` and src/app.ts:1:7, but not src/gone.ts:3." },
	]);
	// Ghostty's windows take hyperlinks, as pi finds from TERM_PROGRAM.
	const agent = sandbox.startTerminal([...model.args, "--tools", "read,grep,edit"], {
		env: { ...model.env, TERM_PROGRAM: "ghostty" },
	});
	try {
		await agent.waitForScreen(AGENT_READY, STARTUP_MS);
		agent.write("Look\r");
		await agent.waitForScreen("but not src/gone.ts:3", 30_000);
		// What the steps found is shown once they are opened.
		agent.write("\x0f");
		await agent.waitForScreen(/app\.ts:1: const first/, 10_000);
		const links = agent
			.output()
			.split("\x1b]8;;")
			.slice(1)
			.map((link) => link.slice(0, Math.min(...[link.indexOf("\x1b"), link.indexOf("\x07")].filter((at) => at >= 0))));
		const file = pathToFileURL(join(sandbox.cwd, "src", "app.ts")).href.replace(/^file:/, "castro:");
		const screen = agent.screen();
		// The file read at the line it starts at, grep's folder and the line it found, the file edited at its change,
		// and the text's references.
		expect(links, screen).toContain(`${file}#L3`);
		expect(links, screen).toContain(pathToFileURL(join(sandbox.cwd, "src")).href.replace(/^file:/, "castro:"));
		expect(links, screen).toContain(`${file}#L1`);
		expect(links, screen).toContain(`${file}#L4`);
		expect(links, screen).toContain(`${file}#L2`);
		expect(links, screen).toContain(`${file}#L1C7`);
		expect(links.some((link) => link.startsWith("file:"))).toBe(false);
		expect(links.some((link) => link.includes("gone.ts"))).toBe(false);
	} finally {
		agent.dispose();
	}
});
