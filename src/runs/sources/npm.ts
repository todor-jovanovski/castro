// npm scripts, from every package.json outside node_modules, run with the package manager the project uses: the one its
// packageManager field or its lockfile names, looking up to the checkout's root, and npm otherwise. Lifecycle scripts,
// and the pre and post scripts a package manager runs around another, are left out.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { shellLine } from "../../shell-quote.ts";
import { type Found, firstLine, found, type RunConfiguration, shown, sourceName } from "../configuration.ts";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

const LIFECYCLE = new Set([
	"preinstall",
	"install",
	"postinstall",
	"preuninstall",
	"uninstall",
	"postuninstall",
	"prepublish",
	"preprepare",
	"prepare",
	"postprepare",
	"prepublishOnly",
	"prepack",
	"postpack",
	"publish",
	"postpublish",
	"preversion",
	"version",
	"postversion",
	"dependencies",
]);

const LOCKFILES: [string, PackageManager][] = [
	["pnpm-lock.yaml", "pnpm"],
	["yarn.lock", "yarn"],
	["bun.lock", "bun"],
	["bun.lockb", "bun"],
	["package-lock.json", "npm"],
	["npm-shrinkwrap.json", "npm"],
];

/** The run configurations of one package.json. */
export function npmConfigurations(root: string, file: string, text: string): Found {
	let manifest: { scripts?: Record<string, unknown>; packageManager?: unknown };
	try {
		manifest = JSON.parse(text) as typeof manifest;
	} catch (error) {
		return found({ problems: [`${shown(root, file)} could not be read: ${firstLine(error)}`] });
	}
	const scripts = Object.entries(manifest.scripts ?? {}).filter(([, value]) => typeof value === "string");
	if (scripts.length === 0) return found();
	const names = new Set(scripts.map(([name]) => name));
	const folder = dirname(file);
	const manager = packageManager(root, folder, manifest.packageManager);
	const configurations: RunConfiguration[] = [];
	for (const [script] of scripts) {
		if (LIFECYCLE.has(script) || isHook(script, names)) continue;
		configurations.push({
			name: sourceName("npm", root, file, script),
			source: shown(root, file),
			command: shellLine([manager, "run", script]),
			cwd: folder,
			env: {},
			after: [],
		});
	}
	return found({ configurations });
}

/** Whether a script is one a package manager runs before or after another, as predev is for dev. */
function isHook(script: string, names: ReadonlySet<string>): boolean {
	const hooked = /^(pre|post)(.+)$/.exec(script)?.[2];
	return hooked !== undefined && names.has(hooked);
}

/** The package manager a package uses: its own packageManager field, or the nearest lockfile up to the root's. */
export function packageManager(root: string, folder: string, declared?: unknown): PackageManager {
	const named = managerOf(declared);
	if (named) return named;
	for (let dir = folder; ; dir = dirname(dir)) {
		for (const [lockfile, manager] of LOCKFILES) {
			if (existsSync(join(dir, lockfile))) return manager;
		}
		if (dir !== folder) {
			const own = declaredIn(join(dir, "package.json"));
			if (own) return own;
		}
		if (relative(root, dir) === "" || dirname(dir) === dir) return "npm";
	}
}

function declaredIn(file: string): PackageManager | undefined {
	try {
		return managerOf((JSON.parse(readFileSync(file, "utf8")) as { packageManager?: unknown }).packageManager);
	} catch {
		return undefined;
	}
}

function managerOf(declared: unknown): PackageManager | undefined {
	const name = typeof declared === "string" ? declared.split("@")[0] : undefined;
	return name === "npm" || name === "pnpm" || name === "yarn" || name === "bun" ? name : undefined;
}
