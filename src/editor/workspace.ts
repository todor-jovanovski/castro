// Which workspace and project a folder belongs to (CONTEXT.md, and the spec's "Storage" and "Processes").
// A workspace is one checkout: the git worktree holding the folder, or the superproject's when the folder is in a
// submodule, and outside git the folder itself. A project is identified by its origin URL, or by its main checkout's
// path when it has no remote, so all of its worktrees share one project folder under ~/.castro/projects.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export interface Workspace {
	/** The checkout's root, as macOS keeps it on disk, so links and differences in case lead to the same workspace. */
	root: string;
	/** What identifies its project: a normalised origin URL, or a path. */
	projectIdentity: string;
	/** The project's folder under ~/.castro/projects, which is only created when there is something to keep in it. */
	projectDir: string;
}

export function workspaceOf(folder: string, home: string = homedir()): Workspace {
	const root = workspaceRoot(folder);
	const { identity, name } = projectOf(root);
	return { root, projectIdentity: identity, projectDir: projectDir(identity, name, home) };
}

export function workspaceRoot(folder: string): string {
	const real = realpathSync.native(folder);
	const superproject = git(real, ["rev-parse", "--show-superproject-working-tree"]);
	if (superproject) return workspaceRoot(superproject);
	const top = git(real, ["rev-parse", "--show-toplevel"]);
	return top ? realpathSync.native(top) : real;
}

/** A project's identity, and its name as people write it, for its folder. */
function projectOf(root: string): { identity: string; name: string } {
	const origin = git(root, ["remote", "get-url", "origin"]);
	if (origin)
		return {
			identity: normaliseRemote(origin),
			name: basename(origin.trim().replace(/\/+$/, "")).replace(/\.git$/i, ""),
		};
	// The main checkout holds the repository every worktree shares.
	const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	const main = common ? realpathSync.native(dirname(common)) : root;
	return { identity: main, name: basename(main) };
}

/**
 * An origin URL without its scheme, user, port, .git suffix or letter case, so the ways of writing one repository's
 * address, such as git@github.com:org/repo.git and https://github.com/org/repo, are one project.
 */
export function normaliseRemote(url: string): string {
	let address = url.trim();
	const scpLike = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.*)$/.exec(address);
	if (scpLike && !/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
		address = `${scpLike[1]}/${scpLike[2]}`;
	} else {
		address = address.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^@/]+@/, "");
		address = address.replace(/^([^/:]+):\d+\//, "$1/");
	}
	return address
		.replace(/\/+$/, "")
		.replace(/\.git$/i, "")
		.toLowerCase();
}

/**
 * A project's folder: named after the repository, with part of a hash of its identity to tell same-named ones apart.
 * The hash alone finds it, so an origin written with other letter case names the folder made first.
 */
export function projectDir(identity: string, name: string, home: string = homedir()): string {
	const projects = join(home, ".castro", "projects");
	const hash = createHash("sha256").update(identity).digest("hex").slice(0, 8);
	const existing = listDir(projects).find((entry) => entry.endsWith(`-${hash}`));
	if (existing) return join(projects, existing);
	const safeName = name.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || "project";
	return join(projects, `${safeName}-${hash}`);
}

function listDir(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}

/**
 * The environment without what points git at a repository other than the folder's, as a git hook sets for its own;
 * a command run from one would otherwise take that repository for the folder's.
 */
export function withoutRepositoryVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(env).filter(([name]) => !REPOSITORY_VARIABLES.has(name)));
}

const REPOSITORY_VARIABLES = new Set([
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE",
	"GIT_PREFIX",
]);

function git(cwd: string, args: string[]): string | undefined {
	const result = spawnSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		env: withoutRepositoryVariables(process.env),
	});
	const output = result.stdout?.trim();
	return result.status === 0 && output ? output : undefined;
}
