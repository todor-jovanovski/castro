// The Chrome the project's browser runs (docs/phase-4-plan.md's step 4): the Google Chrome you have installed, or else
// Chrome for Testing, pinned in Castro's tool lockfile (ADR-0018) and installed the first time a project needs it.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readToolLockfile, toolFolderName } from "../editor/tools/lockfile.ts";
import { thisPackageDir } from "../setup/castro-package.ts";
import { installLayout } from "../setup/install-layout.ts";

export interface ChromeProgram {
	path: string;
	/** What it is, as answers name it. */
	name: string;
}

const CHROME_FOR_TESTING = "chrome-for-testing";
const INSTALLED_CHROME = join("Google Chrome.app", "Contents", "MacOS", "Google Chrome");

/** The Google Chrome installed for every user or for you alone, if there is one. */
export function installedChrome(home: string = homedir()): ChromeProgram | undefined {
	for (const applications of ["/Applications", join(home, "Applications")]) {
		const path = join(applications, INSTALLED_CHROME);
		if (existsSync(path)) return { path, name: "Google Chrome" };
	}
	return undefined;
}

/**
 * The Chrome to run: the installed Google Chrome, or Chrome for Testing, installing it first, which downloads about
 * 150 MB once; progress says so.
 */
export async function chromeProgram(
	progress: (line: string) => void,
	home: string = homedir(),
): Promise<ChromeProgram> {
	const installed = installedChrome(home);
	if (installed) return installed;
	const tool = readToolLockfile(thisPackageDir()).tools[CHROME_FOR_TESTING];
	const command = tool?.commands.chrome;
	if (!tool || !command) throw new Error(`Castro's tool lockfile has no ${CHROME_FOR_TESTING}`);
	const toolsDir = installLayout(home).toolsDir;
	let folder = join(toolsDir, toolFolderName(CHROME_FOR_TESTING, tool));
	if (!existsSync(folder)) {
		progress(`installing Chrome for Testing ${tool.version}, since Google Chrome is not installed`);
		const { ensureTool } = await import("../editor/tools/install.ts");
		folder = await ensureTool({ toolsDir, node: process.execPath }, CHROME_FOR_TESTING, tool);
	}
	return { path: join(folder, command.path), name: `Chrome for Testing ${tool.version}` };
}
