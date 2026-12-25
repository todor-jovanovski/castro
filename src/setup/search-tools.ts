// pi's grep and find tools, its file autocomplete and your ! commands run ripgrep and fd, which pi looks for in its bin
// folder before the PATH and otherwise downloads from their newest release unchecked. Castro links its own there
// instead, which each version pins and installs as it does its Node, so pi never downloads them and never runs whatever
// versions the PATH has.
import { lstatSync, mkdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { castroAgentDir } from "./agent-dir.ts";
import { installLayout, readCurrent, versionDir } from "./install-layout.ts";
import { installedVersionOfThisProcess } from "./running.ts";
import { FD, RIPGREP } from "./runtimes.ts";

/** What a check found, and whether it is as it should be, or was made so. */
export interface Finding {
	ok: boolean;
	/** Whether it was wrong and the check fixed it. */
	fixed: boolean;
	message: string;
}

/**
 * Links pi's ripgrep and fd to an installed version's own, and says what it found. A file of pi's own there, which pi
 * downloaded before Castro linked its tools, is replaced.
 */
export function linkSearchTools(version: string, agentDir: string): Finding {
	const bin = join(agentDir, "bin");
	const linked: string[] = [];
	for (const tool of [RIPGREP, FD]) {
		let program: string;
		try {
			program = realpathSync(join(version, tool.dir, tool.program));
		} catch {
			return {
				ok: false,
				fixed: false,
				message: `Castro's ${tool.name} is gone from ${version}; castro update --force installs it again`,
			};
		}
		const link = join(bin, tool.program);
		if (linkTarget(link) === program) continue;
		mkdirSync(bin, { recursive: true });
		// Replaced in one rename, so a pi starting meanwhile finds either the old program or the new one.
		const staged = `${link}.castro-${process.pid}`;
		rmSync(staged, { force: true });
		symlinkSync(program, staged);
		renameSync(staged, link);
		linked.push(tool.program);
	}
	if (linked.length === 0) return { ok: true, fixed: false, message: "pi's ripgrep and fd are Castro's own" };
	return { ok: true, fixed: true, message: `linked pi's ${linked.join(" and ")} to Castro's own` };
}

/** Where a symlink points, or undefined for anything else, a missing file included. */
function linkTarget(path: string): string | undefined {
	try {
		return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Links the tools of the version this process runs, unless another version is current, which links its own, or it runs
 * from the folder it was built in, which has none.
 */
export function linkThisVersionsSearchTools(home?: string, env?: NodeJS.ProcessEnv): Finding | undefined {
	const layout = installLayout(home);
	const build = installedVersionOfThisProcess(layout);
	if (!build || build !== readCurrent(layout)) return undefined;
	return linkSearchTools(versionDir(layout, build), castroAgentDir(layout.home, env));
}
