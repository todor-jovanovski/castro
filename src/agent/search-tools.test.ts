import {
	cpSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readToolLockfile, toolFolderName } from "../editor/tools/lockfile.ts";
import { linkSearchTools, type SearchToolsTarget } from "./search-tools.ts";

const REPOSITORY = resolve(import.meta.dirname, "..", "..");

let root: string;
let target: SearchToolsTarget;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-search-tools-")));
	const versionDir = join(root, "version");
	mkdirSync(join(versionDir, "nvim"), { recursive: true });
	cpSync(join(REPOSITORY, "nvim", "castro-tools-lock.json"), join(versionDir, "nvim", "castro-tools-lock.json"));
	target = {
		versionDir,
		toolsDir: join(root, "tools"),
		agentDir: join(root, "agent"),
		node: process.execPath,
		install: false,
	};
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Puts a tool in the tools folder, as its installer would, with its program. */
function installed(tool: string, program: string): string {
	const locked = readToolLockfile(target.versionDir).tools[tool];
	if (!locked) throw new Error(`no ${tool} in the lockfile`);
	const folder = join(target.toolsDir, toolFolderName(tool, locked));
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, program), "#!/bin/sh\n", { mode: 0o755 });
	return join(folder, program);
}

describe("pi's ripgrep and fd", () => {
	it("are linked to Castro's own, replacing what pi downloaded, and left alone once they are", async () => {
		const rg = installed("ripgrep", "rg");
		const fd = installed("fd", "fd");
		mkdirSync(join(target.agentDir, "bin"), { recursive: true });
		writeFileSync(join(target.agentDir, "bin", "rg"), "pi's own download");

		const first = await linkSearchTools(target);
		expect(first).toMatchObject({ ok: true, fixed: true });
		expect(first.message).toMatch(/^linked pi's rg \(ripgrep [^)]+\) and fd \(fd [^)]+\) to Castro's own$/);
		expect(readlinkSync(join(target.agentDir, "bin", "rg"))).toBe(rg);
		expect(readlinkSync(join(target.agentDir, "bin", "fd"))).toBe(fd);

		expect(await linkSearchTools(target)).toEqual({
			ok: true,
			fixed: false,
			message: "pi's ripgrep and fd are Castro's own",
		});
	});

	it("follow the version: a link to another version's tool is replaced", async () => {
		const rg = installed("ripgrep", "rg");
		installed("fd", "fd");
		mkdirSync(join(target.agentDir, "bin"), { recursive: true });
		symlinkSync(join(root, "tools", "ripgrep@15.0.0+00000000", "rg"), join(target.agentDir, "bin", "rg"));

		expect((await linkSearchTools(target)).fixed).toBe(true);
		expect(readlinkSync(join(target.agentDir, "bin", "rg"))).toBe(rg);
	});

	it("say which are missing when they may not be installed, linking the rest", async () => {
		installed("fd", "fd");
		const finding = await linkSearchTools(target);
		expect(finding).toEqual({
			ok: false,
			fixed: true,
			message: "Castro's ripgrep is not installed, and offline mode keeps it from being downloaded",
		});
		expect(lstatSync(join(target.agentDir, "bin", "fd")).isSymbolicLink()).toBe(true);
		expect(() => lstatSync(join(target.agentDir, "bin", "rg"))).toThrow();
	});
});
