// Lessons with the built castro (the spec's "Who writes memory"): the agent proposes a lesson and a preference without
// holding its run, the footer counts them, /lessons accepts them, writing the preference into the CLAUDE.md above the
// repository, and the next session loads the lesson's line; finishing a task offers the proposals it left waiting.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { acceptedLessons, generalLessonsDir, listLessons } from "../../src/tasks/lessons.ts";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { repository } from "./repository.ts";
import { scriptedModel, systemPrompts } from "./scripted-model.ts";

describe("lessons", () => {
	test("are proposed by the agent, reviewed in /lessons, and loaded into the next session", async ({ sandbox }) => {
		repository(sandbox, "feat/lessons");
		// Above the repository, so pi loads it and a preference may change it.
		const rules = join(sandbox.root, "CLAUDE.md");
		writeFileSync(rules, "# Rules\n\n- Use plain dashes.\n");
		const model = scriptedModel(sandbox, [
			{
				toolCalls: [
					{
						name: "lesson",
						arguments: {
							action: "propose",
							title: "Run npm ci before the tests: a stale lockfile fails them",
							text: "The tests import from node_modules, which npm install leaves stale.",
							why: "The suite failed twice on a stale install.",
						},
					},
				],
			},
			{
				toolCalls: [
					{
						name: "lesson",
						arguments: {
							action: "propose",
							title: "Fetch before branching",
							file: rules,
							old: "- Use plain dashes.\n",
							new: "- Use plain dashes.\n- Fetch before branching.\n",
							why: "A branch cut from a stale main waited behind.",
						},
					},
				],
			},
			{ text: "Proposed a lesson and a preference." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Learn\r");
			await agent.waitForScreen("Proposed a lesson and a preference.", 30_000);
			await agent.waitForScreen("✎ 2 to review", 10_000);
			agent.write("/lessons\r");
			await agent.waitForScreen("╭─ Lessons", 10_000);
			await agent.waitForScreen(rules, 10_000);
			await agent.waitForScreen("+ - Fetch before branching.", 10_000);
			agent.write("\r");
			await agent.waitForScreen('Wrote "Fetch before branching"', 10_000);
			agent.write("\r");
			await agent.waitForScreen('Accepted "Run npm ci before the tests', 10_000);
			expect(readFileSync(rules, "utf8")).toBe("# Rules\n\n- Use plain dashes.\n- Fetch before branching.\n");
			// A lesson is for every project unless the agent says otherwise.
			expect(listLessons(generalLessonsDir(sandbox.home))).toMatchObject([{ status: "accepted", kind: "lesson" }]);
			agent.write("q");
			// Closed, and reviewed, so the footer counts none.
			const deadline = Date.now() + 10_000;
			while (/╭─ Lessons|✎ \d+ to review/.test(agent.screen())) {
				if (Date.now() > deadline)
					throw new Error(`/lessons is still open, or the footer counts proposals:\n${agent.screen()}`);
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}

		const results = join(sandbox.root, "results.jsonl");
		const next = scriptedModel(sandbox, [{ text: "On it." }]);
		const run = await sandbox.run([...next.args, "-p", "Carry on"], {
			env: { ...next.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results },
		});
		expect(run.status, run.stderr).toBe(0);
		expect(systemPrompts(results)[0]).toContain(
			"one line each; read one's full text with the lesson tool when its line bears on your work:\n- run-npm-ci-before-the: Run npm ci before the tests: a stale lockfile fails them\n",
		);
	});

	test("finishing a task offers the proposals it left waiting", async ({ sandbox }) => {
		repository(sandbox, "feat/login");
		const model = scriptedModel(sandbox, [
			{
				toolCalls: [
					{
						name: "lesson",
						arguments: {
							action: "propose",
							title: "The login form posts twice on Enter",
							text: "Its submit handler and the form's both fire.",
							why: "It took an hour to find.",
						},
					},
				],
			},
			{ toolCalls: [{ name: "task", arguments: { action: "finish", outcome: "Merged as #8" } }] },
			{ text: "Finished login." },
		]);
		const agent = sandbox.startTerminal([...model.args, "--task", "login"], { env: model.env });
		try {
			await agent.waitForScreen("Created the task login for this session", 30_000);
			agent.write("Ship it\r");
			await agent.waitForScreen("╭─ Finish login", 30_000);
			await agent.waitForScreen("Lessons it proposed", 10_000);
			await agent.waitForScreen(/The login form posts twice on Enter +‹ later ›/, 10_000);
			agent.write(" ");
			await agent.waitForScreen(/The login form posts twice on Enter +‹ accept ›/, 10_000);
			await agent.waitForScreen(/branch feat\/login/, 30_000);
			agent.write("\r");
			await agent.waitForScreen('Accepted "The login form posts twice on Enter"', 30_000);
			expect(acceptedLessons(generalLessonsDir(sandbox.home)).map((lesson) => lesson.title)).toEqual([
				"The login form posts twice on Enter",
			]);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});
});
