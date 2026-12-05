// Tasks and ideas with the built castro (the spec's "Tasks and sessions" and "Ideas"): castro --task, the agent's task
// tool keeping the task state, a new session on the task's branch taking it with its state in the system prompt, the
// task in the footer and in the open session's record, and ideas from castro idea and /idea.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { withoutRepositoryVariables, workspaceOf } from "../../src/editor/workspace.ts";
import { openSessions } from "../../src/sessions/open-sessions.ts";
import { generalIdeasDir, ideasDir, listIdeas } from "../../src/tasks/ideas.ts";
import { readTask } from "../../src/tasks/tasks.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

function git(sandbox: CastroSandbox, ...args: string[]): void {
	execFileSync("git", ["-C", sandbox.cwd, ...args], {
		env: { ...withoutRepositoryVariables(process.env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "ignore",
	});
}

/** Makes the sandbox's working folder a repository on a branch of its own. */
function repository(sandbox: CastroSandbox, branch: string): string {
	git(sandbox, "init", "-q", "-b", "main");
	writeFileSync(join(sandbox.cwd, "README.md"), "x\n");
	git(sandbox, "add", ".");
	git(sandbox, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "x");
	git(sandbox, "switch", "-q", "-c", branch);
	return workspaceOf(sandbox.cwd, sandbox.home).projectDir;
}

function systemPrompts(results: string): string[] {
	return readFileSync(results, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => (JSON.parse(line) as { systemPrompt: string }).systemPrompt);
}

describe("tasks", () => {
	test("are created and kept by the agent, and a new session on the task's branch takes it", {
		timeout: 120_000,
	}, async ({ sandbox }) => {
		const project = repository(sandbox, "fix/restart");
		const results = join(sandbox.root, "results.jsonl");
		const first = scriptedModel(sandbox, [
			{
				toolCalls: [
					{
						name: "task",
						arguments: {
							action: "create",
							name: "restart-command",
							goal: "Keep the flags castro started with",
							plan: "- [ ] Read restart.ts\n- [ ] Pass the flags on",
						},
					},
				],
			},
			{
				toolCalls: [
					{ name: "task", arguments: { action: "update", plan: "- [x] Read restart.ts\n- [ ] Pass the flags on" } },
					{ name: "bash", arguments: { command: "git switch -q -c fix/restart-flags" } },
				],
			},
			{ text: "Created the task restart-command." },
		]);
		const env = { ...first.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results };
		const created = await sandbox.run([...first.args, "-p", "Fix /restart"], { env });
		expect(created.status, created.stderr).toBe(0);
		const task = readTask(project, "restart-command");
		// The branch the agent switched to is the task's too, so a session on it takes the task.
		expect(task).toMatchObject({ status: "open", branches: ["fix/restart", "fix/restart-flags"] });
		expect(task?.sessions).toHaveLength(1);
		expect(task?.state.sections.plan).toBe("- [x] Read restart.ts\n- [ ] Pass the flags on");
		expect(systemPrompts(results)[0]).toContain("<memory>\nThis session has no task yet.\n</memory>");

		const second = scriptedModel(sandbox, [{ text: "On it." }]);
		const continued = await sandbox.run([...second.args, "-p", "Carry on"], {
			env: { ...second.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results },
		});
		expect(continued.status, continued.stderr).toBe(0);
		const memory = systemPrompts(results).at(-1) ?? "";
		expect(memory).toContain(
			"This session's task is restart-command (open, plan 1/2, branches fix/restart, fix/restart-flags). Its task state, as this session started:",
		);
		expect(memory).toContain("## Plan\n- [x] Read restart.ts\n- [ ] Pass the flags on");
		expect(readTask(project, "restart-command")?.sessions).toHaveLength(2);
	});

	test("castro --task creates the task it names, and the agent shows it in place of the session's title", {
		timeout: 120_000,
	}, async ({ sandbox }) => {
		const project = repository(sandbox, "feat/login");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "task", arguments: { action: "update", plan: "- [x] One\n- [ ] Two\n- [ ] Three" } }] },
			{ text: "Planned." },
			{ toolCalls: [{ name: "task", arguments: { action: "finish", outcome: "Merged as #7" } }] },
			{ text: "Finished login." },
		]);
		const agent = sandbox.startTerminal([...model.args, "--task", "login"], { env: model.env });
		try {
			await agent.waitForScreen("Created the task login for this session", 30_000);
			expect(readTask(project, "login")?.branches).toEqual(["feat/login"]);
			agent.write("Plan it\r");
			await agent.waitForScreen("Planned.", 30_000);
			await agent.waitForScreen("login 1/3", 10_000);
			const deadline = Date.now() + 10_000;
			while (openSessions(sandbox.home)[0]?.task?.label !== "login 1/3") {
				if (Date.now() > deadline) throw new Error(JSON.stringify(openSessions(sandbox.home)));
				await new Promise((resolve) => setTimeout(resolve, 100));
			}

			agent.write("/idea A dark mode for the orchestrator\r");
			await agent.waitForScreen('Added the idea "A dark mode for the orchestrator"', 10_000);
			agent.write("/idea\r");
			await agent.waitForScreen("castro ideas", 10_000);
			agent.write("\r");
			await agent.waitForScreen(/^.*A dark mode for the orchestrator\s*$/m, 10_000);
			expect(listIdeas(ideasDir(project))).toMatchObject([{ status: "taken", tasks: ["login"] }]);
			agent.write("\x03");

			// A switch made elsewhere in the checkout, as by another agent, is told and not recorded.
			git(sandbox, "switch", "-q", "-c", "someone-else");
			await agent.waitForScreen("The branch changed to someone-else outside this session", 10_000);
			expect(readTask(project, "login")?.branches).toEqual(["feat/login"]);
			git(sandbox, "switch", "-q", "feat/login");
			git(sandbox, "branch", "-q", "-D", "someone-else");

			// Finishing asks what becomes of the idea, and offers the branch, whose work is all on main.
			agent.write("Ship it\r");
			await agent.waitForScreen("castro finish login", 30_000);
			await agent.waitForScreen("[x] branch feat/login", 30_000);
			expect(agent.screen()).toContain("A dark mode for the orchestrator");
			agent.write("\r");
			await agent.waitForScreen("Deleted the branch feat/login", 30_000);
			// Castro moved the checkout to main itself, which is no switch made elsewhere.
			await new Promise((resolve) => setTimeout(resolve, 500));
			expect(agent.screen()).not.toContain("The branch changed to main");
			expect(readTask(project, "login")).toMatchObject({
				status: "finished",
				state: { sections: { outcome: "Merged as #7" } },
			});
			expect(listIdeas(ideasDir(project))).toMatchObject([{ status: "done" }]);
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});

	test("castro idea notes an idea for the folder's project, or a general one", async ({ sandbox }) => {
		const project = repository(sandbox, "main-work");
		const added = await sandbox.run(["idea", "Let", "the", "orchestrator", "start", "agents"]);
		expect(added.status, added.stderr).toBe(0);
		expect(added.stdout).toContain('Added the idea "Let the orchestrator start agents".');
		expect(listIdeas(ideasDir(project)).map((idea) => idea.title)).toEqual(["Let the orchestrator start agents"]);
		const general = await sandbox.run(["idea", "--general", "A new tool"]);
		expect(general.status, general.stderr).toBe(0);
		expect(readdirSync(generalIdeasDir(sandbox.home))).toEqual(["a-new-tool.md"]);
	});
});
