// The terminal UI Castro draws over pi's (ADR-0028), in the built castro: a session from its landing through a turn, as
// it is seen while it goes on, opened, and again once the session is resumed; and the form the agent asks you in.
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-ai";
import { describe, expect } from "vitest";
import { openSessions } from "../../src/sessions/open-sessions.ts";
import { plainPng } from "../support/png.ts";
import { AGENT_READY, type CastroSandbox, STARTUP_MS } from "../support/sandbox.ts";
import type { TerminalSession } from "../support/terminal.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

const [CTRL_D, CTRL_O, CTRL_T] = ["\x04", "\x0f", "\x14"];

interface Entry {
	customType?: string;
	data?: { thoughts?: Record<string, number[][]> };
	message?: { toolName?: string; content?: unknown };
}

/** Clicks the first place the screen shows a text at, as a terminal reports it. */
function click(agent: TerminalSession, text: string): void {
	const lines = agent.screen().split("\n");
	const row = lines.findIndex((line) => line.includes(text));
	const at = `${(lines[row] ?? "").indexOf(text) + 1};${row + 1}`;
	agent.write(`\x1b[<0;${at}M\x1b[<0;${at}m`);
}

/** The entries of the sandbox's one session. */
function entries(sandbox: CastroSandbox): Entry[] {
	const [file] = globSync("sessions/**/*.jsonl", { cwd: sandbox.agentDir });
	return readFileSync(join(sandbox.agentDir, file as string), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
}

/** A command far wider than the terminal, which takes a second. */
const LONG = `sleep 1 && printf 'three\\n' && true${" and-one-more-word".repeat(20)}`;

describe("the agent's terminal UI", () => {
	test("draws a turn from the landing on, and the same with its thoughts' times once it is resumed", async ({
		sandbox,
	}) => {
		const model = scriptedModel(sandbox, [
			{
				thinking: "**Looking around**\n\nThe folder may be empty.\n\nThen there is nothing to say.",
				toolCalls: [
					{ name: "bash", arguments: { command: "printf 'one\\ntwo\\n'" } },
					{ name: "write", arguments: { path: "notes.md", content: "# Notes\n" } },
					{ name: "read", arguments: { path: "gone.md" } },
				],
			},
			{ toolCalls: [{ name: "bash", arguments: { command: LONG } }] },
			{ text: "It holds **notes** now." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen("Where do we start?", STARTUP_MS);
			agent.write("What is here?\r");
			// The box says what the agent does, and leaves to what to the page.
			await agent.waitForScreen(/^╭─ Running a command {2}[\d.]+s ─/m, 30_000);
			await agent.waitForScreen(/─ [\d.]+s · 4 steps · 1 file \+1 ─/, 30_000);
			// The landing goes as the lamp leaves it for the message box.
			const screen = await agent.waitForStillScreen();
			expect(screen).not.toContain("Where do we start?");
			expect(screen).toMatch(/^ ▌ What is here\?/m);
			// A thought is the headline of the steps it led to. A command that took a second, as on a busy Mac, says so.
			expect(screen).toMatch(
				/^ ◇ Looking around {2}[\d.]+s\n {3}\$ printf 'one\\ntwo\\n' {2}→ 2 lines(?: {2}[\d.]+s)?$/m,
			);
			expect(screen).toMatch(/^ ● Wrote notes\.md {2}\+1\n │ {2}\+ +1 {2}# Notes$/m);
			expect(screen).toMatch(/^ ● Reading gone\.md {2}failed\n │ {2}ENOENT/m);
			// The mark of what is over goes once its light has.
			await agent.waitForScreen(
				/^ {3}\$ sleep 1 .* and-one-more-word ?\n {7}and-one.* {2}and \d more lines {2}→ three {2}[\d.]+s$/m,
			);
			expect(screen).toMatch(/^ ◆ It holds notes now\.$/m);
			expect(screen).not.toContain("…");
			expect(screen).not.toContain("Then there is nothing to say.");

			agent.write(CTRL_T);
			const opened = await agent.waitForScreen(/^ ╰╴[\d.]+s$/m);
			expect(opened).toMatch(/^ │ Looking around\n │ The folder may be empty\.\n ├╴[\d.]+s$/m);
			agent.write(CTRL_T + CTRL_O);
			await agent.waitForScreen(/^ │ {2}one\n │ {2}two$/m);
			agent.write(CTRL_O);
			await agent.waitForScreen(/\$ printf .* → 2 lines(?: {2}[\d.]+s)?\n\n/);
			// A click opens what it is on, and only that.
			click(agent, "$ printf");
			const clicked = await agent.waitForScreen(/^ │ {2}one\n │ {2}two$/m);
			expect(clicked).not.toContain("The folder may be empty.");
			click(agent, "Looking around");
			await agent.waitForScreen("The folder may be empty.");
			agent.write(CTRL_D);
			await agent.waitForExit();

			// What it took is kept in the session, by the message each thought is in.
			const turn = entries(sandbox).find((entry) => entry.customType === "castro-turn");
			expect(turn?.data).toMatchObject({ steps: 4, files: 1, added: 1, removed: 0 });
			const [times] = Object.values(turn?.data?.thoughts ?? {});
			expect(times).toEqual([[expect.any(Number), expect.any(Number)]]);
		} finally {
			agent.dispose();
		}

		const again = sandbox.startTerminal([...model.args, "-c"], { env: model.env });
		try {
			const screen = await again.waitForScreen(/─ [\d.]+s · 4 steps · 1 file \+1 ─/, STARTUP_MS);
			expect(screen).toMatch(/^ ◇ Looking around {2}[\d.]+s$/m);
			expect(screen).not.toContain("Where do we");
		} finally {
			again.dispose();
		}
	});

	test("makes room for a picture by its form and the letters', and none where the terminal shows no pictures", async ({
		sandbox,
	}) => {
		writeFileSync(join(sandbox.cwd, "wide.png"), plainPng(600, 300));
		writeFileSync(join(sandbox.cwd, "icon.png"), plainPng(32, 32));
		const read = (path: string) => ({ toolCalls: [{ name: "read", arguments: { path } }] });
		const model = scriptedModel(sandbox, [read("wide.png"), read("icon.png"), { text: "Both are black." }]);
		/** Waits until so many lines lie between the steps that read them, and after the second. */
		const room = (agent: TerminalSession, wide: number, icon: number) =>
			agent.waitForScreen(
				new RegExp(
					`Read wide\\.png  a picture\\n(?: *\\n){${wide}} {3}Read icon\\.png  a picture\\n(?: *\\n){${icon}} ◆ Both`,
				),
				30_000,
			);
		const env = { ...model.env, TERM_PROGRAM: "casterm" };

		// As Casterm was: it said nothing of what it refused, and every picture was a hole in the page.
		const cell = { width: 10, height: 20 };
		const refusing = sandbox.startTerminal(model.args, { env, pictures: { shown: false, cell } });
		try {
			await refusing.waitForScreen(AGENT_READY, STARTUP_MS);
			refusing.write("What is on them?\r");
			await room(refusing, 0, 1);
			expect(refusing.output()).not.toContain("a=T");
			refusing.write(CTRL_D);
			await refusing.waitForExit();
		} finally {
			refusing.dispose();
		}

		const pictures = { shown: true, cell };
		const showing = sandbox.startTerminal([...model.args, "-c"], { env, pictures });
		try {
			// 60 letters wide, and the icon twice its size, with an empty line before and after each.
			await room(showing, 1 + 15 + 1, 1 + 4 + 1);
			expect(showing.output()).toMatch(/a=T,f=100,q=2,C=1,c=60,r=15/);
			pictures.cell = { width: 10, height: 30 };
			showing.resize(120, 41);
			await room(showing, 1 + 10 + 1, 1 + 2 + 1);
		} finally {
			showing.dispose();
		}
	});

	test("asks the agent's questions in a form, and tells the agent what you picked, wrote and added", async ({
		sandbox,
	}) => {
		const questions: JsonObject[] = [
			{
				name: "Storage",
				question: "Where should it be kept?",
				options: [
					{ label: "In memory", recommended: true, sample: "```ts\nconst seen = new Map();\n```" },
					{ label: "In a file", about: "Outlives a restart." },
				],
			},
			{ name: "Name", question: "What is it called?", options: [{ label: "seen" }, { label: "calls" }] },
		];
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "ask", arguments: { questions } }] },
			{ text: "In a file, then." },
			{ toolCalls: [{ name: "ask", arguments: { questions: questions.slice(1) } }] },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Keep it\r");
			await agent.waitForScreen("❯ 1. In memory  recommended", 30_000);
			await agent.waitForScreen("const seen = new Map();");
			expect(openSessions(sandbox.home)).toMatchObject([
				{ state: "waiting", detail: "Where should it be kept? What is it called?" },
			]);
			agent.write("\x1b[B");
			await agent.waitForScreen("❯ 2. In a file");
			agent.write("\t");
			await agent.waitForScreen("↵ done");
			agent.write("for now\r");
			await agent.waitForScreen("“for now”");
			agent.write("2");
			await agent.waitForScreen("What is it called?");
			agent.write("heard\r");
			await agent.waitForScreen("Send these answers?");
			agent.write("1");
			const answered = await agent.waitForScreen("In a file, then.", 30_000);
			expect(answered).toMatch(/^ ▌ Storage {2}In a file\n ▌ +“for now”\n ▌ Name +“heard”$/m);
			const told = entries(sandbox).find((entry) => entry.message?.toolName === "ask");
			expect(told?.message?.content).toEqual([
				{
					type: "text",
					text: 'Where should it be kept?\n  In a file\n  On "In a file" they add: for now\n\nWhat is it called?\n  “heard”',
				},
			]);

			// Left without an answer, the turn stops.
			agent.write("And its name\r");
			await agent.waitForScreen("❯ 1. seen", 30_000);
			agent.write("\x1b");
			await agent.waitForScreen(/─ stopped · /, 30_000);
			await agent.waitForScreen(/● Asked {2}Name {2}The user left the questions without an answer/);
		} finally {
			agent.dispose();
		}
	});

	test("tells the agent to choose itself where nobody can answer", async ({ sandbox }) => {
		const ask = { questions: [{ name: "A", question: "Which?", options: [{ label: "One" }, { label: "Two" }] }] };
		const model = scriptedModel(sandbox, [{ toolCalls: [{ name: "ask", arguments: ask }] }, { text: "One." }]);
		const printed = await sandbox.run([...model.args, "-p", "Choose"], { env: model.env });
		expect(printed.status, printed.stderr).toBe(0);
		expect(printed.stdout.trim()).toBe("One.");
		const told = entries(sandbox).find((entry) => entry.message?.toolName === "ask");
		expect(JSON.stringify(told?.message)).toContain("Nobody can answer in this run.");
	});
});
