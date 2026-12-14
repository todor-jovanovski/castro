// Discovering run configurations (the spec's "Running and debugging", docs/phase-4-plan.md's step 1): read live from
// the files git does not ignore, or outside git by a walk that skips bin, obj, node_modules and the like, as C#
// solutions are found, each time they are listed or started, so a teammate's change to a shared file is never shadowed
// by a copy. The run file then adds what those files cannot say, and defines run configurations of its own.
import { spawn } from "node:child_process";
import { type Dirent, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { withoutRepositoryVariables } from "../editor/workspace.ts";
import { type Found, firstLine, found, merged, type RunConfiguration, type RunGroup, shown } from "./configuration.ts";
import { readRunFiles, runFilePaths } from "./run-file.ts";
import { COMPOSE_FILES, composeConfigurations } from "./sources/compose.ts";
import { launchSettingsConfigurations } from "./sources/dotnet.ts";
import { justConfigurations } from "./sources/just.ts";
import { makeConfigurations } from "./sources/make.ts";
import { mauiConfigurations, phoneRunCommand } from "./sources/maui.ts";
import { npmConfigurations } from "./sources/npm.ts";
import { commandRunner, type Run } from "./sources/run-command.ts";
import { launchConfigurations, tasksConfigurations } from "./sources/vscode.ts";

export interface Discovery {
	configurations: RunConfiguration[];
	groups: RunGroup[];
	/** What could not be read or run, one line each, for the agent. */
	problems: string[];
	/** The run file's two places, whether or not they exist. */
	runFiles: { private: string; committed: string };
}

const MAKEFILES = ["GNUmakefile", "makefile", "Makefile"];
const JUSTFILES = ["justfile", ".justfile", "Justfile"];
const FILE_NAMES = new Set(["launchSettings.json", "package.json", ...MAKEFILES, ...JUSTFILES, ...COMPOSE_FILES]);
const VSCODE_FILES = [".vscode/tasks.json", ".vscode/launch.json"];
/** The project files a phone app's run configurations come from (sources/maui.ts). */
const PROJECT_EXTENSION = ".csproj";
/** The folders a walk outside git skips, as finding C# solutions does. */
const SKIPPED = new Set([".git", "bin", "obj", "node_modules", "packages"]);
const WALK_DEPTH = 20;

export interface DiscoverOptions {
	/** The project's Castro folder, which holds the private run file. */
	projectDir: string;
	/** The environment the sources' own tools, just and docker, run in, and VS Code's ${env:...} reads. */
	env: NodeJS.ProcessEnv;
	run?: Run;
}

/** Every run configuration and group of a checkout, with the run file's additions. */
export async function discover(root: string, options: DiscoverOptions): Promise<Discovery> {
	const run = options.run ?? commandRunner(options.env);
	const files = await sourceFiles(root);
	const read = (file: string) => readFileSync(file, "utf8");
	const results: Found[] = [];
	const composeFolders = new Set<string>();
	const justfileFolders = new Set<string>();
	for (const file of files) {
		const name = basename(file);
		try {
			if (name === "launchSettings.json" && basename(dirname(file)) === "Properties") {
				results.push(launchSettingsConfigurations(root, file, read(file)));
			} else if (name.endsWith(PROJECT_EXTENSION)) {
				results.push(mauiConfigurations(root, file, read(file)));
			} else if (name === "package.json") {
				results.push(npmConfigurations(root, file, read(file)));
			} else if (MAKEFILES.includes(name) && firstOf(files, file, MAKEFILES)) {
				results.push(makeConfigurations(root, file, read(file)));
			} else if (JUSTFILES.includes(name) && !justfileFolders.has(dirname(file))) {
				justfileFolders.add(dirname(file));
				results.push(await justConfigurations(root, file, run));
			} else if (COMPOSE_FILES.includes(name) && !composeFolders.has(dirname(file))) {
				composeFolders.add(dirname(file));
				results.push(await composeConfigurations(root, file, run));
			} else if (file === join(root, ".vscode", "tasks.json")) {
				results.push(tasksConfigurations(root, file, read(file), options.env));
			} else if (file === join(root, ".vscode", "launch.json")) {
				results.push(launchConfigurations(root, file, read(file), options.env));
			}
		} catch (error) {
			results.push(found({ problems: [`${shown(root, file)} could not be read: ${firstLine(error)}`] }));
		}
	}
	const discovered = merged(results);
	const runFiles = runFilePaths(options.projectDir, root);
	return withRunFile(withDistinctNames(discovered, root), readRunFiles(runFiles, root), root, runFiles);
}

/** Whether a Makefile is the one make would read in its folder, the first of make's names there. */
function firstOf(files: readonly string[], file: string, names: readonly string[]): boolean {
	const folder = dirname(file);
	return names.find((name) => files.includes(join(folder, name))) === basename(file);
}

/** .NET projects that share a name in two folders take their folder's path instead, so every name is one run's. */
function withDistinctNames(discovered: Found, root: string): Found {
	const counts = new Map<string, number>();
	for (const configuration of discovered.configurations) {
		counts.set(configuration.name, (counts.get(configuration.name) ?? 0) + 1);
	}
	const configurations = discovered.configurations.map((configuration) => {
		if ((counts.get(configuration.name) ?? 0) < 2 || !configuration.name.startsWith("dotnet:")) return configuration;
		const profile = configuration.name.slice(configuration.name.lastIndexOf("/") + 1);
		const folder = relative(root, dirname(dirname(join(root, configuration.source))));
		return { ...configuration, name: `dotnet:${folder || "."}/${profile}` };
	});
	return { ...discovered, configurations };
}

/** The discovered run configurations with the run file's additions, and the run file's own. */
function withRunFile(
	discovered: Found,
	runFile: ReturnType<typeof readRunFiles>,
	root: string,
	runFiles: { private: string; committed: string },
): Discovery {
	const problems = [...discovered.problems, ...runFile.problems];
	const byName = new Map(discovered.configurations.map((configuration) => [configuration.name, configuration]));
	for (const entry of runFile.runs) {
		const existing = byName.get(entry.name);
		if (existing) {
			if (entry.command !== undefined || entry.cwd !== undefined) {
				problems.push(
					`${entry.file}: [runs."${entry.name}"] sets command or cwd, which come from ${existing.source}; a run file entry for a discovered run adds only ready, after, env and a phone app's device`,
				);
			}
			if (entry.device !== undefined && !existing.phone) {
				problems.push(`${entry.file}: [runs."${entry.name}"] sets device, which only a phone app's run takes`);
			}
			const phone = existing.phone && entry.device ? { ...existing.phone, device: entry.device } : existing.phone;
			byName.set(entry.name, {
				...existing,
				env: { ...existing.env, ...entry.env },
				...(entry.ready ? { ready: entry.ready } : {}),
				...(entry.after ? { after: entry.after } : {}),
				...(phone ? { phone, command: phoneRunCommand(phone) } : {}),
			});
			continue;
		}
		if (entry.name.includes(":")) {
			problems.push(
				`${entry.file}: [runs."${entry.name}"] names no discovered run configuration; a run of the run file's own has a name without a source, as api`,
			);
			continue;
		}
		if (entry.command === undefined) {
			problems.push(`${entry.file}: [runs.${entry.name}] needs a command, since no discovered run has its name`);
			continue;
		}
		if (entry.device !== undefined) {
			problems.push(`${entry.file}: [runs.${entry.name}] sets device, which only a phone app's discovered run takes`);
		}
		byName.set(entry.name, {
			name: entry.name,
			source: entry.file,
			command: entry.command,
			cwd: entry.cwd ?? root,
			env: entry.env,
			after: entry.after ?? [],
			...(entry.ready ? { ready: entry.ready } : {}),
		});
	}
	const groups = new Map(discovered.groups.map((group) => [group.name, group]));
	for (const entry of runFile.groups)
		groups.set(entry.name, { name: entry.name, source: entry.file, runs: entry.runs });
	const configurations = [...byName.values()];
	for (const configuration of configurations) {
		for (const name of configuration.after) {
			if (!byName.has(name)) problems.push(`${configuration.name} waits for ${name}, which is no run configuration`);
		}
	}
	for (const group of groups.values()) {
		for (const name of group.runs) {
			if (!byName.has(name)) problems.push(`The group ${group.name} starts ${name}, which is no run configuration`);
		}
	}
	return { configurations, groups: [...groups.values()], problems, runFiles };
}

/** The files of a checkout run configurations come from, such as its package.json files, absolute, in a stable order. */
export async function sourceFiles(root: string): Promise<string[]> {
	const listed = await gitFiles(root);
	const files = listed ?? walk(root);
	return files
		.filter((file) => !file.split("/").includes("node_modules"))
		.filter((file) => isSourceFile(root, file))
		.filter((file) => existsSync(file))
		.sort();
}

function isSourceFile(root: string, file: string): boolean {
	const name = basename(file);
	return FILE_NAMES.has(name) || name.endsWith(PROJECT_EXTENSION) || VSCODE_FILES.includes(relative(root, file));
}

/** The files git lists that do not ignore, tracked or not; undefined outside git. */
function gitFiles(root: string): Promise<string[] | undefined> {
	const pathspecs = [
		...[...FILE_NAMES].map((name) => `:(glob)**/${name}`),
		`:(glob)**/*${PROJECT_EXTENSION}`,
		...VSCODE_FILES,
	];
	return new Promise((resolve) => {
		const child = spawn(
			"git",
			["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...pathspecs],
			{ env: withoutRepositoryVariables(process.env), stdio: ["ignore", "pipe", "ignore"] },
		);
		let output = "";
		child.stdout.setEncoding("utf8").on("data", (data: string) => {
			output += data;
		});
		child.once("error", () => resolve(undefined));
		child.once("close", (code) => {
			if (code !== 0) return resolve(undefined);
			resolve([...new Set(output.split("\0").filter(Boolean))].map((file) => join(root, file)));
		});
	});
}

/** The source files under a folder outside git, skipping the folders that only hold what builds and installs make. */
function walk(root: string): string[] {
	const files: string[] = [];
	const visit = (dir: string, depth: number) => {
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (!SKIPPED.has(entry.name) && depth < WALK_DEPTH) visit(path, depth + 1);
			} else if (entry.isFile() && isSourceFile(root, path)) {
				files.push(path);
			}
		}
	};
	visit(root, 0);
	return files;
}
