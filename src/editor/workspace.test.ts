import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ensureProjectDir,
	normaliseRemote,
	projectLabel,
	readProjectFile,
	withoutRepositoryVariables,
	workspaceOf,
} from "./workspace.ts";

let root: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-workspace-")));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** git with none of your configuration, and no hooks. */
function git(cwd: string, ...args: string[]): void {
	execFileSync("git", ["-C", cwd, ...args], {
		env: { ...withoutRepositoryVariables(process.env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "ignore",
	});
}

function repository(name: string): string {
	const dir = join(root, name);
	mkdirSync(join(dir, "src"), { recursive: true });
	git(dir, "init", "-q", "-b", "main");
	writeFileSync(join(dir, "README.md"), "x\n");
	git(dir, "add", ".");
	git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "x");
	return dir;
}

describe("workspaceOf", () => {
	it("is the checkout holding a folder, whatever its case or the links on the way", () => {
		const repo = repository("Repo");
		symlinkSync(repo, join(root, "link"));
		const workspace = workspaceOf(join(repo, "src"), root);
		expect(workspace.root).toBe(repo);
		expect(workspaceOf(join(root, "link", "src"), root).root).toBe(repo);
		expect(workspaceOf(join(root, "REPO", "SRC"), root).root).toBe(repo);
	});

	it("is the folder itself outside git, which is a project of its own", () => {
		const folder = join(root, "notes");
		mkdirSync(folder);
		const workspace = workspaceOf(folder, root);
		expect(workspace.root).toBe(folder);
		expect(workspace.projectIdentity).toBe(folder);
		expect(workspace.git).toBe(false);
		expect(workspace.projectDir).toMatch(new RegExp(`^${root}/\\.castro/projects/notes-[0-9a-f]{8}$`));
	});

	it("gives every worktree of a project its own workspace and the project's one folder", () => {
		const repo = repository("app");
		git(repo, "worktree", "add", "-q", join(root, "app-feature"), "-b", "feature");
		const main = workspaceOf(repo, root);
		const feature = workspaceOf(join(root, "app-feature"), root);
		expect(feature.root).toBe(join(root, "app-feature"));
		expect(feature.projectDir).toBe(main.projectDir);
		expect(main.projectIdentity).toBe(repo);
	});

	it("identifies a project by its origin, wherever it is checked out", () => {
		const first = repository("one");
		const second = repository("two");
		git(first, "remote", "add", "origin", "git@github.com:Org/Shop.git");
		git(second, "remote", "add", "origin", "https://github.com/org/shop");
		const workspace = workspaceOf(first, root);
		expect(workspace.projectIdentity).toBe("github.com/org/shop");
		expect(workspace.projectDir).toMatch(/\/Shop-[0-9a-f]{8}$/);
		// Once the project has its folder, every spelling of its origin finds it.
		mkdirSync(workspace.projectDir, { recursive: true });
		expect(workspaceOf(second, root).projectDir).toBe(workspace.projectDir);
	});

	it("carries a project's folder over to its origin once it gains one, with what it keeps", () => {
		const repo = repository("tool");
		const before = workspaceOf(repo, root);
		expect(before.git).toBe(true);
		expect(before.mainCheckout).toBe(repo);
		ensureProjectDir(before);
		writeFileSync(join(before.projectDir, "kept.txt"), "x");
		expect(readProjectFile(before.projectDir)).toEqual({ identity: repo, main: repo });

		git(repo, "remote", "add", "origin", "git@github.com:me/castro-tool.git");
		const after = workspaceOf(repo, root);
		expect(after.projectIdentity).toBe("github.com/me/castro-tool");
		expect(projectLabel(after.projectDir)).toBe("castro-tool");
		expect(readFileSync(join(after.projectDir, "kept.txt"), "utf8")).toBe("x");
		expect(existsSync(before.projectDir)).toBe(false);
		expect(readProjectFile(after.projectDir)).toEqual({ identity: "github.com/me/castro-tool", main: repo });
	});

	it("is the superproject's checkout for a folder in a submodule", () => {
		const library = repository("library");
		const app = repository("app");
		git(app, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "vendor/library");
		expect(workspaceOf(join(app, "vendor", "library"), root).root).toBe(app);
	});
});

describe("workspaceOf in a git hook", () => {
	it("looks at the folder, not the repository the hook's variables name", () => {
		const repo = repository("app");
		const other = repository("other");
		const saved = { GIT_DIR: process.env.GIT_DIR, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE };
		process.env.GIT_DIR = join(other, ".git");
		process.env.GIT_INDEX_FILE = join(other, ".git", "index");
		try {
			expect(workspaceOf(join(repo, "src"), root).root).toBe(repo);
		} finally {
			for (const [name, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
		}
	});
});

describe("normaliseRemote", () => {
	it("writes one repository's addresses the same way", () => {
		for (const url of [
			"git@github.com:org/repo.git",
			"https://github.com/org/repo",
			"https://user@github.com/Org/Repo.git/",
			"ssh://git@github.com:22/org/repo.git",
			"git://github.com/org/repo",
		]) {
			expect(normaliseRemote(url)).toBe("github.com/org/repo");
		}
	});
});
