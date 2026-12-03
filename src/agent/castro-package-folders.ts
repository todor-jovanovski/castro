import { resolve, sep } from "node:path";
import { DefaultPackageManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { nodeMajor, packageFolderSuffix } from "../setup/package-folders.ts";

type Scope = "user" | "project" | "temporary";

/** The parts of pi's package manager that decide where packages go, which its types keep private. */
interface PackageManagerInternals {
	agentDir: string;
	getNpmInstallRoot(scope: Scope, temporary: boolean): string;
	getManagedNpmInstallPath(source: { name: string }, scope: Scope): string;
	getGitInstallRoot(scope: Scope): string | undefined;
	getTemporaryDir(prefix: string, suffix?: string, ref?: string): string;
}

const FOLDER_METHODS = [
	"getNpmInstallRoot",
	"getManagedNpmInstallPath",
	"getGitInstallRoot",
	"getTemporaryDir",
] as const;

let applied = false;

/**
 * Has pi keep the packages it installs for Castro in the package folders of the Node major version this process runs
 * on (src/setup/package-folders.ts): your packages, a project's and those of -e, while the package folders of a pi
 * setup that castro import reads stay pi's. Throws when pi no longer decides its package folders where Castro changes
 * them, so the tests of a pi upgrade fail rather than every Node major version sharing them again.
 */
export function useCastrosPackageFolders(options: { major?: number; agentDir?: string } = {}): void {
	const manager = DefaultPackageManager.prototype as unknown as PackageManagerInternals;
	const missing = FOLDER_METHODS.filter((name) => typeof manager[name] !== "function");
	if (missing.length > 0) {
		throw new Error(`pi's package manager has no ${missing.join(", ")}, where Castro picks its package folders`);
	}
	const suffix = packageFolderSuffix(options.major ?? nodeMajor());
	if (applied || !suffix) return;
	applied = true;
	const castroAgentDir = resolve(options.agentDir ?? getAgentDir());
	const isCastros = (instance: PackageManagerInternals) => {
		if (typeof instance.agentDir !== "string") {
			throw new Error("pi's package manager no longer keeps its agentDir, by which Castro tells its own packages");
		}
		return resolve(instance.agentDir) === castroAgentDir;
	};
	const pis = {
		getNpmInstallRoot: manager.getNpmInstallRoot,
		getManagedNpmInstallPath: manager.getManagedNpmInstallPath,
		getGitInstallRoot: manager.getGitInstallRoot,
		getTemporaryDir: manager.getTemporaryDir,
	};

	// Temporary installs go through getTemporaryDir, which every other method calls for them.
	manager.getNpmInstallRoot = function (scope, temporary) {
		const root = pis.getNpmInstallRoot.call(this, scope, temporary);
		return temporary || !isCastros(this) ? root : `${root}${suffix}`;
	};
	manager.getManagedNpmInstallPath = function (source, scope) {
		const path = pis.getManagedNpmInstallPath.call(this, source, scope);
		if (scope === "temporary" || !isCastros(this)) return path;
		const piRoot = pis.getNpmInstallRoot.call(this, scope, false);
		if (!path.startsWith(`${piRoot}${sep}`)) {
			throw new Error(`pi's package manager installs ${source.name} in ${path}, outside its folder ${piRoot}`);
		}
		return `${this.getNpmInstallRoot(scope, false)}${path.slice(piRoot.length)}`;
	};
	manager.getGitInstallRoot = function (scope) {
		const root = pis.getGitInstallRoot.call(this, scope);
		return root === undefined || !isCastros(this) ? root : `${root}${suffix}`;
	};
	manager.getTemporaryDir = function (prefix, folder, ref) {
		return pis.getTemporaryDir.call(this, isCastros(this) ? `${prefix}${suffix}` : prefix, folder, ref);
	};
}
