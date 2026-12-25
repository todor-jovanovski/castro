// Handoffs and briefings with the built castro (the spec's "Context renewal" and "Tasks and sessions"): /handoff and the
// threshold carry the work on in a continued session in the same process, from the task state, the handoff and your
// last exchange; Esc during the handoff's turn cancels it, and a message sent meanwhile waits; the finishing dialog
// never holds a handoff; a new session starts with a briefing from the session index; and compaction, the safety net,
// keeps the task state.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect } from "vitest";
import { ASK_GUIDELINE } from "../../src/agent/ask-before-editing.ts";
import { settingsFile } from "../../src/settings.ts";
import { ideasDir } from "../../src/tasks/ideas.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { repository } from "./repository.ts";
import { scriptedModel, systemPrompts } from "./scripted-model.ts";

/** Ctrl+Option+Shift+U as the Kitty keyboard protocol reports it, as WezTerm sends it with Castro's keys. */
const TOGGLE_UNFOCUSED = "\x1b[117;8u";

const HANDOFF = [
	"## What I was doing",
	"Building the login form.",
	"## Where things stand",
	"The form is written.",
	"## What comes next",
	"Its validation.",
	"## Watch out for",
	"Nothing yet.",
].join("\n\n");

interface Entry {
	type: string;
	customType?: string;
	parentSession?: string;
	data?: unknown;
	summary?: string;
	content?: unknown;
	message?: { role: string; content: unknown };
}

/** The sandbox's session files, the oldest first. */
function sessionFiles(sandbox: CastroSandbox): string[] {
	const root = join(sandbox.agentDir, "sessions");
	if (!existsSync(root)) return [];
	return readdirSync(root)
		.flatMap((dir) => readdirSync(join(root, dir)).map((name) => join(root, dir, name)))
		.sort();
}

/** The sandbox's session files, the oldest first, each as its entries. */
function sessions(sandbox: CastroSandbox): { file: string; entries: Entry[] }[] {
	return sessionFiles(sandbox).map((file) => ({
		file,
		entries: readFileSync(file, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Entry),
	}));
}

function text(content: unknown): string {
	if (typeof content === "string") return content;
	return (content as { type: string; text?: string }[]).map((part) => part.text ?? "").join("");
}

async function eventually(check: () => boolean, what: string, ms: number): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`${what} never came`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

function settings(sandbox: CastroSandbox, toml: string): void {
	const file = settingsFile(sandbox.home);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, toml);
}

describe("handoffs", () => {
	test("/handoff carries the work on in a continued session, from the task state, the handoff and the last exchange", async ({
		sandbox,
	}) => {
		const project = repository(sandbox, "feat/login");
		const results = join(sandbox.root, "results.jsonl");
		const model = scriptedModel(sandbox, [
			{
				toolCalls: [
					{
						name: "task",
						arguments: {
							action: "create",
							name: "login",
							goal: "Build the login form",
							plan: "- [ ] Form\n- [ ] Validation",
						},
					},
					{ name: "write", arguments: { path: "form.ts", content: "export {};\n" } },
				],
			},
			{ text: "Wrote the form." },
			// The handoff's turn.
			{
				toolCalls: [
					{
						name: "task",
						arguments: { action: "update", plan: "- [x] Form\n- [ ] Validation", line: "Built the form" },
					},
				],
			},
			{ text: `Here it is.\n\n${HANDOFF}` },
			// The continued session's first run.
			{ text: "Carrying on with the validation." },
		]);
		const agent = sandbox.startTerminal(model.args, {
			env: { ...model.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results },
		});
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Build the login form\r");
			await agent.waitForScreen("Wrote the form.", 30_000);
			// Switches the continued session keeps, as it goes on with the same work.
			agent.write("/ask on\r");
			await agent.waitForScreen("Ask before editing is on");
			agent.write(TOGGLE_UNFOCUSED);
			await agent.waitForScreen("unfocused");
			agent.write("/handoff the validation\r");
			await agent.waitForScreen("handed off as you asked", 30_000);
			const screen = agent.screen();
			expect(screen).toContain("Build the login form");
			expect(screen).toContain("Wrote the form.");
			expect(screen).not.toContain("Handing off");
			agent.write("Carry on\r");
			await agent.waitForScreen("Carrying on with the validation.", 30_000);
			expect(agent.screen()).toContain("asks before editing");
			expect(agent.screen()).toContain("unfocused");

			const [first, continued] = sessions(sandbox);
			expect(first && continued).toBeTruthy();
			if (!first || !continued) return;
			expect(continued.entries[0]?.parentSession).toBe(first.file);
			expect(first.entries.some((entry) => entry.customType === "castro-handed-off")).toBe(true);
			// The continued session keeps the task, and starts from the handoff and the last exchange, word for word.
			expect(continued.entries.find((entry) => entry.customType === "castro-task")?.data).toMatchObject({
				name: "login",
			});
			const handoff = continued.entries.find((entry) => entry.type === "custom_message");
			expect(handoff?.customType).toBe("castro-handoff");
			expect(text(handoff?.content)).toContain(`Its handoff:\n\n${HANDOFF}`);
			expect(text(handoff?.content)).toContain("- Files changed (1): form.ts");
			expect(text(handoff?.content)).toContain("The user asked this session to focus on: the validation");
			const messages = continued.entries.filter((entry) => entry.type === "message").map((entry) => entry.message);
			expect(messages.slice(0, 2).map((message) => [message?.role, text(message?.content)])).toEqual([
				["user", "Build the login form"],
				["assistant", "Wrote the form."],
			]);
			// Its system prompt holds the task state as the handoff's turn left it, and no briefing.
			const prompt = systemPrompts(results).at(-1) ?? "";
			expect(prompt).toContain("This session's task is login (open, plan 1/2, branch feat/login)");
			expect(prompt).not.toContain("Briefing on");
			expect(prompt).toContain(ASK_GUIDELINE);
			// The handoff is kept in the project's folder.
			const kept = readdirSync(join(project, "handoffs"));
			expect(kept).toHaveLength(1);
			expect(readFileSync(join(project, "handoffs", kept[0] as string), "utf8")).toContain(HANDOFF);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});

	test("hand off on their own as a run ends past the threshold, cutting a long last message in the middle", async ({
		sandbox,
	}) => {
		settings(sandbox, "[handoff]\nthreshold = 40_000\n");
		const model = scriptedModel(sandbox, [{ text: "Read it all." }, { text: HANDOFF }, { text: "Done." }]);
		const log = Array.from({ length: 4000 }, (_, i) => `Line ${i} of the build log, which goes on and on`).join("\n");
		const agent = sandbox.startTerminal([...model.args, `Read this log:\n${log}`], { env: model.env });
		try {
			// The long message pushes the handoff's line off the screen, so the session files and the meter tell. The
			// continued session's file is there before what goes into it.
			const isHandoff = (entry: Entry) => entry.customType === "castro-handoff";
			await eventually(
				() => sessionFiles(sandbox).length === 2 && sessions(sandbox)[1]?.entries.some(isHandoff) === true,
				"the continued session's handoff",
				60_000,
			);
			await agent.waitForScreen(/ \d{1,2}% full/, 30_000);
			const [, continued] = sessions(sandbox);
			if (!continued) throw new Error("no continued session");
			const handoff = continued.entries.find(isHandoff) as
				| (Entry & { details?: { reason: string; tokens?: number } })
				| undefined;
			expect(handoff?.details?.reason).toBe("threshold");
			expect(handoff?.details?.tokens).toBeGreaterThan(40_000);
			const user = continued.entries.find((entry) => entry.message?.role === "user")?.message;
			const said = text(user?.content);
			expect(said).toMatch(/^Read this log:\nLine 0 of the build log/);
			expect(said).toContain("characters cut here; the whole of it is in session");
			expect(said).toMatch(/Line 3999 of the build log, which goes on and on$/);
			expect(said.length).toBeLessThan(13_000);
			// A run in the continued session, which is lean again, hands off no more.
			agent.write("Carry on\r");
			await agent.waitForScreen("Done.", 30_000);
			expect(sessions(sandbox)).toHaveLength(2);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});

	test("cancel with Esc during the handoff's turn, and a message sent meanwhile goes to the session that goes on", async ({
		sandbox,
	}) => {
		const model = scriptedModel(sandbox, [
			{ text: "Hi." },
			// The handoff's turn, which Esc stops.
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 30" } }] },
			{ text: "Noted the other thing." },
			// The next handoff's turn, during which you send a message.
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 2" } }] },
			{ text: HANDOFF },
			{ text: "Got the last thing." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Hello\r");
			await agent.waitForScreen("Hi.", 30_000);
			agent.write("/handoff\r");
			await agent.waitForScreen("sleep 30", 30_000);
			agent.write("And another thing\r");
			await agent.waitForScreen("Your message goes to the continued session.", 10_000);
			agent.write("\x1b");
			await agent.waitForScreen("The handoff was cancelled; this session goes on.", 20_000);
			// The message goes back into the message editor, as no continued session started, to send as it is.
			await agent.waitForScreen(/❯ And another thing /, 10_000);
			agent.write("\r");
			await agent.waitForScreen("Noted the other thing.", 30_000);
			expect(sessions(sandbox)).toHaveLength(1);
			agent.write("/handoff\r");
			await agent.waitForScreen("sleep 2", 30_000);
			agent.write("One last thing\r");
			await agent.waitForScreen("Your message goes to the continued session.", 10_000);
			await agent.waitForScreen("handed off as you asked", 30_000);
			await agent.waitForScreen("Got the last thing.", 30_000);
			const [, continued] = sessions(sandbox);
			// pi records the system prompt in the transcript too, which is no message of yours or the agent's.
			const said = continued?.entries.flatMap((entry) =>
				entry.message && entry.message.role !== "system" ? [[entry.message.role, text(entry.message.content)]] : [],
			);
			expect(said).toEqual([
				["user", "And another thing"],
				["assistant", "Noted the other thing."],
				["user", "One last thing"],
				["assistant", "Got the last thing."],
			]);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});
});

/** Whether the sandbox's repository has a local branch. */
function hasBranch(sandbox: CastroSandbox, branch: string): boolean {
	return spawnSync("git", ["-C", sandbox.cwd, "branch", "--list", branch], { encoding: "utf8" }).stdout.trim() !== "";
}

describe("the finishing dialog", () => {
	test("opens in the continued session of a handoff its run ended past the threshold with, which goes first", async ({
		sandbox,
	}) => {
		settings(sandbox, "[handoff]\nthreshold = 40_000\n");
		repository(sandbox, "feat/login");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "task", arguments: { action: "finish", outcome: "Merged as #8" } }] },
			{ text: "Done with login." },
			{ text: HANDOFF },
		]);
		const log = Array.from({ length: 4000 }, (_, i) => `Line ${i} of the build log, which goes on and on`).join("\n");
		const agent = sandbox.startTerminal([...model.args, "--task", "login", `Ship it once this passes:\n${log}`], {
			env: model.env,
		});
		try {
			// The handoff reads the prompt cache while it is warm, before the dialog waits for you, which needs no model.
			await eventually(() => sessionFiles(sandbox).length === 2, "the continued session", 60_000);
			await agent.waitForScreen("╭─ Finish login", 30_000);
			await agent.waitForScreen("● branch feat/login", 30_000);
			agent.write("\r");
			await agent.waitForScreen("Deleted the branch feat/login", 30_000);
			expect(hasBranch(sandbox, "feat/login")).toBe(false);
			const [, continued] = sessions(sandbox);
			const handoff = continued?.entries.find((entry) => entry.customType === "castro-handoff") as
				| (Entry & { details?: { reason: string } })
				| undefined;
			expect(handoff?.details?.reason).toBe("threshold");
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});

	test("is set aside by a handoff while it waits for you, and opens again in the continued session as you left it", async ({
		sandbox,
	}) => {
		settings(sandbox, "[handoff]\nthreshold = 40_000\n");
		repository(sandbox, "feat/login");
		const go = join(sandbox.root, "go");
		const model = scriptedModel(sandbox, [
			{
				toolCalls: [
					{
						name: "bash",
						arguments: { command: `while [ ! -f ${go} ]; do sleep 0.2; done; echo built`, run_in_background: true },
					},
					{ name: "task", arguments: { action: "finish", outcome: "Merged as #8" } },
				],
			},
			{ text: "Done with login." },
			// The background command's end starts a run, whose long answer takes the context past the threshold.
			{ text: `The build passed.\n\n${"word ".repeat(40_000)}` },
			{ text: HANDOFF },
		]);
		const agent = sandbox.startTerminal([...model.args, "--task", "login"], { env: model.env });
		try {
			await agent.waitForScreen("Created the task login for this session", STARTUP_MS);
			agent.write("Ship it\r");
			await agent.waitForScreen("╭─ Finish login", 30_000);
			await agent.waitForScreen("● branch feat/login", 30_000);
			agent.write(" ");
			await agent.waitForScreen("○ branch feat/login", 10_000);
			writeFileSync(go, "");
			await eventually(() => sessionFiles(sandbox).length === 2, "the continued session", 60_000);
			// The dialog closed as the handoff began, so this is the one the continued session opened again.
			await agent.waitForScreen("○ branch feat/login", 30_000);
			agent.write("\r");
			await agent.waitForScreen("Finished login", 30_000);
			expect(agent.screen()).not.toContain("╭─ Finish login");
			expect(hasBranch(sandbox, "feat/login")).toBe(true);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});
});

describe("a handoff's background commands", () => {
	test("carry on into the continued session, which hears of their end, even one that ends during the handoff's turn", async ({
		sandbox,
	}) => {
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 1 && echo built", run_in_background: true } }] },
			{ text: "Started the build." },
			// The handoff's turn, during which the build ends.
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 3" } }] },
			{ text: HANDOFF },
			// The continued session's turn on the build's end.
			{ text: "The build is done." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Start the build\r");
			await agent.waitForScreen("Started the build.", 30_000);
			agent.write("/handoff\r");
			await agent.waitForScreen("handed off as you asked", 30_000);
			await agent.waitForScreen("The build is done.", 30_000);
			const [, continued] = sessions(sandbox);
			const end = continued?.entries.find((entry) => entry.customType === "castro-background");
			expect(text(end?.content)).toContain("sleep 1 && echo built");
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});
});

describe("briefings", () => {
	test("tell a new session of the open tasks, the sessions that did something and the open ideas", async ({
		sandbox,
	}) => {
		const project = repository(sandbox, "docs/notes");
		const results = join(sandbox.root, "results.jsonl");
		const first = scriptedModel(sandbox, [
			{
				toolCalls: [
					{ name: "task", arguments: { action: "create", name: "notes", goal: "Write the release notes" } },
					{ name: "write", arguments: { path: "NOTES.md", content: "# Notes\n" } },
				],
			},
			{ text: "Wrote the notes." },
		]);
		const wrote = await sandbox.run([...first.args, "-p", "Write the notes"], { env: first.env });
		expect(wrote.status, wrote.stderr).toBe(0);
		const added = await sandbox.run(["idea", "A dark mode"]);
		expect(added.status, added.stderr).toBe(0);
		expect(readdirSync(ideasDir(project))).toHaveLength(1);

		const second = scriptedModel(sandbox, [{ text: "On it." }]);
		const briefed = await sandbox.run([...second.args, "-p", "What now?"], {
			env: { ...second.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results },
		});
		expect(briefed.status, briefed.stderr).toBe(0);
		const prompt = systemPrompts(results)[0] ?? "";
		expect(prompt).toContain("Briefing on the project work, as this session started:");
		expect(prompt).toContain("Open tasks, this branch's first, then by when they were last worked on:");
		expect(prompt).toMatch(/- notes \(branch docs\/notes, (just now|\d+m ago)\): Write the release notes/);
		expect(prompt).toMatch(/- (just now|\d+m ago), notes: Write the notes \(1 file\) \([0-9a-f]{8}-[0-9a-f]{4}\)/);
		expect(prompt).toContain("The project has 1 open idea; the idea tool lists them.");
		// The briefing is kept in the session, which shows it and gives it again as it resumes.
		const briefedSession = sessions(sandbox).at(-1);
		expect(briefedSession?.entries.some((entry) => entry.customType === "castro-briefing")).toBe(true);

		// The landing shows what it tells of, and it stands folded atop the transcript once that begins.
		const agent = sandbox.startTerminal(second.args, { env: second.env });
		try {
			await agent.waitForScreen(/◇ notes .*Write the release notes/, 30_000);
			await agent.waitForScreen(/(just now|\d+m ago) +Write the notes \(1 file\)/, 10_000);
			agent.write("And now?\r");
			await agent.waitForScreen("· Briefing  1 open task · 1 recent session · 1 open idea", 30_000);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});
});

describe("compaction", () => {
	test("keeps the task state rather than a summary of its own, as the safety net", async ({ sandbox }) => {
		repository(sandbox, "feat/compact");
		settings(sandbox, "[handoff]\nautomatic = false\n");
		// A window this small for pi's compaction makes every run overflow it.
		mkdirSync(sandbox.agentDir, { recursive: true });
		writeFileSync(
			join(sandbox.agentDir, "settings.json"),
			`${JSON.stringify({ compaction: { reserveTokens: 126_000, keepRecentTokens: 200 } })}\n`,
		);
		const model = scriptedModel(sandbox, [
			{
				toolCalls: [
					{ name: "task", arguments: { action: "create", name: "compact", goal: "Keep the task state" } },
					{ name: "bash", arguments: { command: "echo one" } },
				],
			},
			// Output long enough to push the context past pi's trigger, past which compaction keeps it as the recent part.
			{ toolCalls: [{ name: "bash", arguments: { command: "seq 1 1500" } }] },
			{ text: "Ran both." },
		]);
		const ran = await sandbox.run([...model.args, "-p", "Run them"], { env: model.env });
		expect(ran.status, ran.stderr).toBe(0);
		const compaction = sessions(sandbox)[0]?.entries.find((entry) => entry.type === "compaction");
		expect(compaction?.summary).toMatch(/^The earlier part of this session was compacted/);
		expect(compaction?.summary).toContain("Its task compact holds what it was doing");
		expect(compaction?.summary).toContain("## Goal\nKeep the task state");
	});
});
