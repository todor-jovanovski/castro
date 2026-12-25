import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { linkSearchTools } from "./search-tools.ts";

let root: string;
let bin: string;
beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-search-tools-")));
	bin = join(root, "agent", "bin");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** An installed version whose links lead to a ripgrep and an fd of its own. */
function version(name: string): { dir: string; rg: string; fd: string } {
	const dir = join(root, "versions", name);
	mkdirSync(dir, { recursive: true });
	const install = (tool: string, program: string) => {
		const folder = join(root, tool, name);
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, program), "#!/bin/sh\n", { mode: 0o755 });
		symlinkSync(join("..", "..", tool, name), join(dir, tool));
		return join(folder, program);
	};
	return { dir, rg: install("ripgrep", "rg"), fd: install("fd", "fd") };
}

it("links pi's ripgrep and fd to the version's own, replacing what pi downloaded or another version linked", () => {
	const [first, second] = [version("1"), version("2")];
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "rg"), "pi's own download");
	const link = (from: string) => linkSearchTools(from, join(root, "agent"));

	expect(link(first.dir)).toEqual({ ok: true, fixed: true, message: "linked pi's rg and fd to Castro's own" });
	expect(readlinkSync(join(bin, "rg"))).toBe(first.rg);
	expect(link(first.dir)).toMatchObject({ ok: true, fixed: false });
	expect(link(second.dir)).toMatchObject({ ok: true, fixed: true });
	expect(readlinkSync(join(bin, "fd"))).toBe(second.fd);
});

it("says when a version's own is gone", () => {
	const { dir, rg } = version("1");
	rmSync(rg);
	expect(linkSearchTools(dir, join(root, "agent"))).toMatchObject({ ok: false, fixed: false });
});
