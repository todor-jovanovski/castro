// A git repository in the sandbox's working folder, for the tests of what tasks and sessions do with branches.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { withoutRepositoryVariables, workspaceOf } from "../../src/editor/workspace.ts";
import type { CastroSandbox } from "../support/sandbox.ts";

export function git(sandbox: CastroSandbox, ...args: string[]): void {
	execFileSync("git", ["-C", sandbox.cwd, ...args], {
		env: { ...withoutRepositoryVariables(process.env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "ignore",
	});
}

/** Makes the sandbox's working folder a repository on a branch of its own; returns its project's folder. */
export function repository(sandbox: CastroSandbox, branch: string): string {
	git(sandbox, "init", "-q", "-b", "main");
	writeFileSync(join(sandbox.cwd, "README.md"), "x\n");
	git(sandbox, "add", ".");
	git(sandbox, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "x");
	git(sandbox, "switch", "-q", "-c", branch);
	return workspaceOf(sandbox.cwd, sandbox.home).projectDir;
}
