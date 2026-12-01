// pi's grep and find tools, its file autocomplete and your ! commands run ripgrep and fd, which pi looks for in its bin
// folder before the PATH and otherwise downloads from their newest release unchecked. Castro links its own there
// instead, pinned and checked in its tool lockfile (ADR-0018), from the version that is current, so pi never downloads
// them and never runs whatever versions the PATH has.
import { lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { readToolLockfile, toolFolderName } from "../editor/tools/lockfile.ts";
import type { Finding } from "../herdr/plugin.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { readCastroPackage, thisPackageDir } from "../setup/castro-package.ts";
import { installLayout, readCurrent } from "../setup/install-layout.ts";

/** Each tool from Castro's tool lockfile, with the program pi looks for in its bin folder. */
const SEARCH_TOOLS = [
	{ tool: "ripgrep", program: "rg" },
	{ tool: "fd", program: "fd" },
] as const;

export interface SearchToolsTarget {
	/** The version whose tools to link: an installed version's folder, or a built package run from where it is. */
	versionDir: string;
	/** ~/.castro/tools. */
	toolsDir: string;
	/** Castro's settings folder for pi, whose bin folder pi looks in. */
	agentDir: string;
	/** Castro's own Node, which the tool installer needs. */
	node: string;
	/** Whether a tool that is not installed may be downloaded, which offline mode rules out. */
	install: boolean;
	log?: (line: string) => void;
}

/**
 * Links pi's ripgrep and fd to the version's own, installing them first where allowed, and says what it found. A file
 * of pi's own there, which pi downloaded before Castro linked its tools, is replaced.
 */
export async function linkSearchTools(target: SearchToolsTarget): Promise<Finding> {
	const lockfile = readToolLockfile(target.versionDir);
	const bin = join(target.agentDir, "bin");
	const linked: string[] = [];
	const missing: string[] = [];
	for (const { tool, program } of SEARCH_TOOLS) {
		const locked = lockfile.tools[tool];
		const command = locked?.commands[program];
		if (!locked || !command) throw new Error(`Castro's tool lockfile has no ${tool} with ${program}`);
		let folder = join(target.toolsDir, toolFolderName(tool, locked));
		if (!exists(folder)) {
			if (!target.install) {
				missing.push(tool);
				continue;
			}
			// Loaded only to install, since every agent start links the tools.
			const { ensureTool } = await import("../editor/tools/install.ts");
			folder = await ensureTool({ toolsDir: target.toolsDir, node: target.node, log: target.log }, tool, locked);
		}
		const programPath = join(folder, command.path);
		const link = join(bin, program);
		if (linkTarget(link) === programPath) continue;
		mkdirSync(bin, { recursive: true });
		// Replaced in one rename, so a pi starting meanwhile finds either the old program or the new one.
		const staged = `${link}.castro-${process.pid}`;
		rmSync(staged, { force: true });
		symlinkSync(programPath, staged);
		renameSync(staged, link);
		linked.push(`${program} (${tool} ${locked.version})`);
	}
	if (missing.length > 0) {
		return {
			ok: false,
			fixed: linked.length > 0,
			message:
				missing.length === 1
					? `Castro's ${missing[0]} is not installed, and offline mode keeps it from being downloaded`
					: `Castro's ${missing.join(" and ")} are not installed, and offline mode keeps them from being downloaded`,
		};
	}
	if (linked.length > 0)
		return { ok: true, fixed: true, message: `linked pi's ${linked.join(" and ")} to Castro's own` };
	return { ok: true, fixed: false, message: "pi's ripgrep and fd are Castro's own" };
}

function exists(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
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
 * What linking the tools of the version this process runs takes, unless another version is current, which links its
 * own; a built package run from where it is, as in the tests, links its own when no version is installed.
 */
export function thisVersionSearchTools(options: {
	install: boolean;
	home?: string;
	env?: NodeJS.ProcessEnv;
	log?: (line: string) => void;
}): SearchToolsTarget | undefined {
	const versionDir = thisPackageDir();
	const layout = installLayout(options.home);
	const current = readCurrent(layout);
	if (current !== undefined && current !== readCastroPackage(versionDir).build) return undefined;
	return {
		versionDir,
		toolsDir: layout.toolsDir,
		agentDir: castroAgentDir(layout.home, options.env),
		node: process.execPath,
		install: options.install,
		log: options.log,
	};
}
