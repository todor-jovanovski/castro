// Starting an agent on a task from the orchestrator end to end (the spec's "Open sessions and the orchestrator"), in a
// throwaway herdr session with Castro installed: the popup lists a task no session works on, and Enter at a path that
// does not exist has herdr make a worktree there on the task's branch, as a workspace of its own, where an agent on
// the task starts in a tab named after it and is told the worktree is new.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { ensureProjectDir, withoutRepositoryVariables, workspaceOf } from "../../src/editor/workspace.ts";
import { openSessions } from "../../src/sessions/open-sessions.ts";
import { parseState } from "../../src/tasks/task-state.ts";
import { createTask, readTask } from "../../src/tasks/tasks.ts";
import { castroTest as test } from "./fixtures.ts";
import { invoke, newWorkspace, panes, tabs, waitFor } from "./herdr-session.ts";

function repository(folder: string): void {
	mkdirSync(folder, { recursive: true });
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", folder, ...args], {
			env: { ...withoutRepositoryVariables(process.env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
			stdio: "ignore",
		});
	git("init", "-q", "-b", "main");
	writeFileSync(join(folder, "README.md"), "x\n");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "x");
}

describe("the orchestrator's tasks", () => {
	test("start an agent on a task in a new worktree on its branch", async ({ herdr }) => {
		const shop = join(herdr.root, "shop");
		repository(shop);
		const project = ensureProjectDir(workspaceOf(shop, herdr.home));
		await createTask(project, { name: "cart", state: parseState("## Goal\nA cart"), branch: "feat/cart" });
		await newWorkspace(herdr, "web");

		const client = herdr.attachClient({ cols: 140, rows: 40 });
		try {
			await invoke(herdr, "sessions");
			await client.waitForScreen("castro sessions", 30_000);
			await client.waitForScreen(/task +cart {2}A cart/);
			client.write("\r");
			await client.waitForScreen(`start cart in › ${shop}`);
			const worktree = join(herdr.root, "shop-cart");
			// Ctrl+U clears the path it offers.
			client.write("\x15");
			client.write(worktree);
			client.write("\r");

			const agent = await waitFor("An agent on the task", async () =>
				openSessions(herdr.home).find((record) => record.task?.name === "cart"),
			);
			expect(agent.cwd).toBe(realpathSync(worktree));
			const workspace = await waitFor("The agent's pane", async () => {
				const { workspaces } = await herdr.cli<{ workspaces: { workspace_id: string }[] }>("workspace", "list");
				for (const { workspace_id } of workspaces) {
					if ((await panes(herdr, workspace_id)).some((pane) => pane.agent === "castro")) return workspace_id;
				}
				return undefined;
			});
			expect((await tabs(herdr, workspace)).map((tab) => tab.label)).toEqual(["cart"]);
			expect(readTask(project, "cart")).toMatchObject({ branches: ["feat/cart"], fresh: [] });
		} finally {
			client.dispose();
		}
	});
});
