// Which workspace and project a folder belongs to (CONTEXT.md, and the spec's "Storage" and "Processes").
// A workspace is one checkout: the git worktree holding the folder, or the superproject's when the folder is in a
// submodule, and outside git the folder itself. A project is identified by its origin URL, or by its main checkout's
// path when it has no remote, so all of its worktrees share one project folder under ~/.castro/projects; one identified
// by its path that gains an origin carries its folder over to its new identity.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";

export interface Workspace {
	/** The checkout's root, as macOS keeps it on disk, so links and differences in case lead to the same workspace. */
	root: string;
	/** What identifies its project: a normalised origin URL, or a path. */
	projectIdentity: string;
	/** The project's folder under ~/.castro/projects, which is only created when there is something to keep in it. */
	projectDir: string;
	/** The project's main checkout, which holds the repository its worktrees share; outside git, the folder itself. */
	mainCheckout: string;
	/** Whether the workspace is a git checkout. */
	git: boolean;
}

export function workspaceOf(folder: string, home: string = homedir()): Workspace {
	const root = workspaceRoot(folder);
	const project = projectOf(root);
	return {
		root,
		projectIdentity: project.identity,
		projectDir: carriedOver(project, home),
		mainCheckout: project.main,
		git: project.git,
	};
}

/** A workspace for a folder Castro cannot ask git about, as one that is gone: a project of its own. */
export function folderOnly(folder: string, home: string = homedir()): Workspace {
	return {
		root: folder,
		projectIdentity: folder,
		projectDir: projectDir(folder, basename(folder), home),
		mainCheckout: folder,
		git: false,
	};
}

export function workspaceRoot(folder: string): string {
	const real = realpathSync.native(folder);
	const superproject = git(real, ["rev-parse", "--show-superproject-working-tree"]);
	if (superproject) return workspaceRoot(superproject);
	const top = git(real, ["rev-parse", "--show-toplevel"]);
	return top ? realpathSync.native(top) : real;
}

interface ProjectFacts {
	identity: string;
	/** Its name as people write it, for its folder. */
	name: string;
	main: string;
	git: boolean;
	/** For a project identified by its origin, the identity its main checkout's path gave it before it had one. */
	pathIdentity?: string;
}

function projectOf(root: string): ProjectFacts {
	// The main checkout holds the repository every worktree shares.
	const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	const main = common ? realpathSync.native(dirname(common)) : root;
	const origin = common ? git(root, ["remote", "get-url", "origin"]) : undefined;
	if (!origin) return { identity: main, name: basename(main), main, git: !!common };
	return {
		identity: normaliseRemote(origin),
		name: basename(origin.trim().replace(/\/+$/, "")).replace(/\.git$/i, ""),
		main,
		git: true,
		pathIdentity: main,
	};
}

/**
 * The project's folder, carrying over the one its main checkout's path named before it gained an origin, so its tasks
 * and ideas stay with it. Two agents may carry it over at once; the one whose rename fails finds it already moved.
 */
function carriedOver(project: ProjectFacts, home: string): string {
	const dir = projectDir(project.identity, project.name, home);
	if (!project.pathIdentity || existsSync(dir)) return dir;
	const earlier = existingProjectDir(project.pathIdentity, home);
	if (!earlier) return dir;
	try {
		renameSync(earlier, dir);
		writeProjectFile(dir, { identity: project.identity, main: project.main });
	} catch {}
	return dir;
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
	const existing = existingProjectDir(identity, home);
	if (existing) return existing;
	const safeName = name.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || "project";
	return join(projectsDir(home), `${safeName}-${identityHash(identity)}`);
}

export function projectsDir(home: string = homedir()): string {
	return join(home, ".castro", "projects");
}

function identityHash(identity: string): string {
	return createHash("sha256").update(identity).digest("hex").slice(0, 8);
}

function existingProjectDir(identity: string, home: string): string | undefined {
	const hash = identityHash(identity);
	const existing = listDir(projectsDir(home)).find((entry) => entry.endsWith(`-${hash}`));
	return existing && join(projectsDir(home), existing);
}

/** What a project's folder records of it in its project.json. */
export interface ProjectFile {
	identity: string;
	/** Its main checkout as an agent last found it, from which the orchestrator finds its checkouts. */
	main?: string;
}

export function readProjectFile(dir: string): ProjectFile | undefined {
	try {
		const parsed = JSON.parse(readFileSync(join(dir, "project.json"), "utf8")) as ProjectFile;
		return typeof parsed.identity === "string" ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function writeProjectFile(dir: string, file: ProjectFile): void {
	writeFileAtomically(join(dir, "project.json"), `${JSON.stringify(file, null, "\t")}\n`);
}

/** Creates the workspace's project folder, now that there is something to keep in it, recording what it is. */
export function ensureProjectDir(workspace: Workspace): string {
	mkdirSync(workspace.projectDir, { recursive: true });
	rememberProject(workspace);
	return workspace.projectDir;
}

/** Brings the project's project.json up to date with its main checkout, if its folder exists. */
export function rememberProject(workspace: Workspace): void {
	if (!existsSync(workspace.projectDir)) return;
	const current = readProjectFile(workspace.projectDir);
	if (current?.identity === workspace.projectIdentity && current.main === workspace.mainCheckout) return;
	try {
		writeProjectFile(workspace.projectDir, { identity: workspace.projectIdentity, main: workspace.mainCheckout });
	} catch {}
}

/** A project's name as its folder carries it, without the hash that tells same-named ones apart. */
export function projectLabel(dir: string): string {
	return basename(dir).replace(/-[0-9a-f]{8}$/, "");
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
