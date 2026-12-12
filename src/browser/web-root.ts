// Where the front end's code is, which the debugger maps the browser's scripts to through their source maps
// (docs/phase-4-plan.md's step 4). js-debug maps a script's address to a file under its web root, so a dev server's
// /src/App.tsx is <web root>/src/App.tsx, and only the folder the dev server serves from makes that right: the folder
// of the package.json that uses a front end's dev server or framework, or the one the agent names.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { sourceFiles } from "../runs/discover.ts";

/** The packages whose dev servers serve a front end's code, by themselves or under a framework. */
const DEV_SERVERS = [
	"vite",
	"next",
	"nuxt",
	"astro",
	"gatsby",
	"parcel",
	"react-scripts",
	"webpack-dev-server",
	"@angular/cli",
	"@angular/build",
	"@angular-devkit/build-angular",
	"@sveltejs/kit",
	"@remix-run/dev",
	"@react-router/dev",
	"@vue/cli-service",
	"@rsbuild/core",
	"@rspack/cli",
	"ember-cli",
];

const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

/** The folders of a checkout whose package.json uses a front end's dev server, in a stable order. */
export async function frontEndFolders(checkout: string): Promise<string[]> {
	const folders: string[] = [];
	for (const file of await sourceFiles(checkout)) {
		if (basename(file) !== "package.json") continue;
		try {
			const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
			const used = { ...(manifest.dependencies as object), ...(manifest.devDependencies as object) };
			if (DEV_SERVERS.some((name) => name in used)) folders.push(dirname(file));
		} catch {
			// A package.json that is not JSON uses nothing.
		}
	}
	return folders;
}

export interface SourceMapping {
	webRoot: string;
	/** js-debug's own, with the web root, and Turbopack's project as Next.js finds it. */
	sourceMapPathOverrides: Record<string, string>;
	/** The checkout's other front ends, which the agent may name instead. */
	others: string[];
}

/**
 * How the debugger maps the browser's scripts to the checkout's files: to the folder the agent names, or else the
 * checkout's front end, the first of several, or the checkout itself where it has none.
 */
export async function sourceMapping(checkout: string, named?: string): Promise<SourceMapping> {
	const found = await frontEndFolders(checkout);
	const webRoot = named ? resolve(checkout, named) : (found[0] ?? checkout);
	if (named && !existsSync(webRoot)) throw new Error(`There is no folder ${named} in ${checkout}`);
	const project = turbopackProject(checkout, webRoot);
	return {
		webRoot,
		sourceMapPathOverrides: {
			"webpack:///./~/*": `${webRoot}/node_modules/*`,
			"webpack:////*": "/*",
			"webpack://@?:*/?:*/*": `${webRoot}/*`,
			"webpack://?:*/*": `${webRoot}/*`,
			"meteor://💻app/*": `${webRoot}/*`,
			"turbopack://[project]/*": `${project}/*`,
			"turbopack:///[project]/*": `${project}/*`,
		},
		others: found.filter((folder) => folder !== webRoot),
	};
}

/**
 * Turbopack's project, which Next.js takes to be the nearest folder holding a lockfile, from the app's up to the
 * checkout's, and the app's own where none does.
 */
function turbopackProject(checkout: string, webRoot: string): string {
	for (let folder = webRoot; ; folder = dirname(folder)) {
		if (LOCKFILES.some((name) => existsSync(join(folder, name)))) return folder;
		const fromCheckout = relative(checkout, folder);
		if (fromCheckout === "" || fromCheckout.startsWith("..") || isAbsolute(fromCheckout)) return webRoot;
	}
}
