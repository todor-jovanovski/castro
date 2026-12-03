// What Castro adds to pi's installs of your pi packages and a project's, which each Node major version keeps in folders
// of its own (ADR-0022). castro update and castro rollback install yours for the Node of the version that becomes
// current, in its current step, so the first agent on a new Node starts as fast as ever. As an agent starts, pi installs
// whatever is still missing, a project's packages included; Castro first removes the project's package folders of
// Node major versions no installed version runs, and then says why packages install again, or, offline, where pi
// leaves out what it cannot install without a word, which packages it left out.
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CONFIG_DIR_NAME, DefaultPackageManager, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { log } from "../log.ts";
import { piRunsOffline } from "../offline.ts";
import { installLayout } from "../setup/install-layout.ts";
import { installedNodeMajors, nodeMajor, packageFolderMajor, prunePackageFolders } from "../setup/package-folders.ts";
import { installedVersionOfThisProcess } from "../setup/running.ts";

/**
 * Installs your pi packages that this Node major version's folders lack, as pi would as an agent starts, saying what it
 * installs and what it could not; a project's wait for an agent to start in it.
 */
export async function installYourPackages(print: (line: string) => void): Promise<void> {
	const agentDir = getAgentDir();
	const cwd = homedir();
	const major = nodeMajor();
	const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager, commandOutput: "capture" });
	manager.setProgressCallback((event) => {
		if (event.type === "start" && event.action === "install") print(`Installing ${event.source} for Node ${major}`);
	});
	const installFailures = (await manager.resolve()).installFailures ?? [];
	for (const failure of installFailures) {
		print(`Could not install ${failure.source} for Node ${major}: ${firstLine(failure.message)}`);
	}
	const failed = new Set(installFailures.map((failure) => failure.source));
	const missing = notInstalled(manager.listConfiguredPackages()).filter((source) => !failed.has(source));
	if (missing.length > 0 && piRunsOffline()) {
		print(
			`Offline, so ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not installed for Node ${major} yet.`,
		);
	}
}

/** A package your settings or a project's list, as pi's package manager reports it. */
type ConfiguredPackage = ReturnType<DefaultPackageManager["listConfiguredPackages"]>[number];

/** The parts of pi's package manager Castro follows its installs by, which its types keep private. */
interface ResolveInternals {
	agentDir: string;
	cwd: string;
	resolve: DefaultPackageManager["resolve"];
	listConfiguredPackages(): ConfiguredPackage[];
}

export interface PackageNotice {
	message: string;
	level: "info" | "warning";
}

const notices: PackageNotice[] = [];
const said = new Set<string>();
let watching = false;

/** What the agent has to say about its package installs since the last call, which the extension shows. */
export function takePackageNotices(): PackageNotice[] {
	return notices.splice(0);
}

/**
 * Has every resolve of Castro's own packages, as an agent starts and reloads, first remove the project's package
 * folders of Node major versions no installed version runs, then say why packages it installs again do, or, offline,
 * which ones pi left out. Throws when pi no longer resolves packages where Castro follows it, so the tests of a pi
 * upgrade fail.
 */
export function watchPackageInstalls(options: { agentDir?: string; major?: number } = {}): void {
	const manager = DefaultPackageManager.prototype as unknown as ResolveInternals;
	const missingMethods = (["resolve", "listConfiguredPackages"] as const).filter(
		(name) => typeof manager[name] !== "function",
	);
	if (missingMethods.length > 0) {
		throw new Error(`pi's package manager has no ${missingMethods.join(", ")}, by which Castro follows its installs`);
	}
	if (watching) return;
	watching = true;
	const castroAgentDir = resolve(options.agentDir ?? getAgentDir());
	const major = options.major ?? nodeMajor();
	const piResolve = manager.resolve;
	manager.resolve = async function (this: ResolveInternals, onMissing) {
		if (typeof this.agentDir !== "string" || typeof this.cwd !== "string") {
			throw new Error(
				"pi's package manager no longer keeps its agentDir and cwd, by which Castro follows its installs",
			);
		}
		if (resolve(this.agentDir) !== castroAgentDir) return piResolve.call(this, onMissing);
		const roots = { user: castroAgentDir, project: join(this.cwd, CONFIG_DIR_NAME) };
		pruneProjectPackageFolders(roots.project);
		const configured = this.listConfiguredPackages();
		const missing = configured.filter((pkg) => !pkg.installedPath);
		const resolved = await piResolve.call(this, onMissing);
		if (missing.length === 0) return resolved;
		if (piRunsOffline()) {
			const left = notInstalled(this.listConfiguredPackages());
			if (left.length > 0) {
				say(`Offline, so pi left out ${left.join(", ")}, not installed for Node ${major} yet.`, "warning");
			}
		} else if (missing.some((pkg) => hasOtherMajorsFolders(roots[pkg.scope], major))) {
			say(`pi installed packages again for Node ${major}, since each Node major version keeps its own.`, "info");
		}
		return resolved;
	};
}

function say(message: string, level: PackageNotice["level"]): void {
	if (said.has(message)) return;
	said.add(message);
	notices.push({ message, level });
	log("agent", message);
}

/**
 * Removes a project's package folders of Node major versions no installed version runs, which only an installed
 * version can tell; nothing when it cannot tell for every installed version. A failure never keeps an agent from
 * starting.
 */
function pruneProjectPackageFolders(folder: string): void {
	try {
		const layout = installLayout();
		if (!installedVersionOfThisProcess(layout)) return;
		const majors = installedNodeMajors(layout);
		if (!majors) return;
		for (const name of prunePackageFolders(folder, majors)) {
			log("agent", `removed ${join(folder, name)}, whose Node no installed version runs`);
		}
	} catch (error) {
		log("agent", `removing ${folder}'s package folders of other Node versions failed: ${(error as Error).message}`);
	}
}

function hasOtherMajorsFolders(root: string, major: number): boolean {
	let names: string[];
	try {
		names = readdirSync(root);
	} catch {
		return false;
	}
	return names.some((name) => {
		const folderMajor = packageFolderMajor(name);
		return folderMajor !== undefined && folderMajor !== major;
	});
}

function notInstalled(configured: ConfiguredPackage[]): string[] {
	return configured.filter((pkg) => !pkg.installedPath).map((pkg) => pkg.source);
}

function firstLine(message: string): string {
	return message.trim().split("\n")[0] ?? message;
}
