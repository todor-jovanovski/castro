// VS Code's tasks and launch configurations, from the checkout's .vscode/tasks.json and launch.json: shell, process and
// npm tasks, with dependsOn as what they wait for and a background task's endsPattern as its readiness signal; .NET and
// Node launch configurations, run without the debugger, which step 2 of docs/phase-4-plan.md starts them under, with
// their preLaunchTask as what they wait for, and compounds as run groups. VS Code's variables are resolved where Castro
// knows their value; a configuration that uses another, such as ${file}, is left out, saying so.
import { homedir } from "node:os";
import { basename, isAbsolute, join, sep } from "node:path";
import { shellLine, shellQuote } from "../../shell-quote.ts";
import {
	type Found,
	firstLine,
	found,
	type Readiness,
	type RunConfiguration,
	type RunGroup,
	shown,
} from "../configuration.ts";
import { parseJsonc } from "../jsonc.ts";
import { packageManager } from "./npm.ts";

type Quoted = string | { value?: string | string[]; quoting?: string };

interface TaskOptions {
	cwd?: string;
	env?: Record<string, unknown>;
}

interface Task {
	label?: string;
	type?: string;
	command?: Quoted;
	args?: Quoted[];
	options?: TaskOptions;
	dependsOn?: string | string[];
	isBackground?: boolean;
	problemMatcher?: unknown;
	script?: string;
	path?: string;
	osx?: Partial<Task>;
}

interface LaunchConfiguration {
	name?: string;
	type?: string;
	request?: string;
	program?: string;
	projectPath?: string;
	args?: string[] | string;
	cwd?: string;
	env?: Record<string, unknown>;
	preLaunchTask?: string;
	runtimeExecutable?: string;
	runtimeArgs?: string[];
	serverReadyAction?: { pattern?: string };
	osx?: Partial<LaunchConfiguration>;
}

/** Why a value could not be resolved: the variable it uses that Castro has no value for. */
class Unresolved extends Error {}

/** Resolves VS Code's variables in a value, throwing Unresolved for one Castro has no value for. */
export function resolveVariables(value: string, root: string, env: NodeJS.ProcessEnv): string {
	return value.replace(/\$\{([^}]+)\}/g, (whole, variable: string) => {
		if (variable === "workspaceFolder" || variable === "workspaceRoot" || variable === "cwd") return root;
		if (variable === "workspaceFolderBasename") return basename(root);
		if (variable === "userHome") return homedir();
		if (variable === "pathSeparator" || variable === "/") return sep;
		if (variable.startsWith("env:")) return env[variable.slice(4)] ?? "";
		throw new Unresolved(whole);
	});
}

/** The run configurations of .vscode/tasks.json. */
export function tasksConfigurations(root: string, file: string, text: string, env: NodeJS.ProcessEnv): Found {
	let tasksFile: { tasks?: Task[]; options?: TaskOptions; osx?: { options?: TaskOptions } };
	try {
		tasksFile = parseJsonc(text) as typeof tasksFile;
	} catch (error) {
		return found({ problems: [`${shown(root, file)} could not be read: ${firstLine(error)}`] });
	}
	const shared = { ...tasksFile.options, ...tasksFile.osx?.options };
	const configurations: RunConfiguration[] = [];
	const problems: string[] = [];
	for (const raw of tasksFile.tasks ?? []) {
		const task: Task = { ...raw, ...raw.osx };
		const label = task.label ?? (task.type === "npm" && task.script ? `npm: ${task.script}` : undefined);
		if (!label) continue;
		const name = `task:${label}`;
		try {
			const options = { ...shared, ...task.options, env: { ...shared.env, ...task.options?.env } };
			const cwd = folder(options.cwd, root, env) ?? root;
			let command: string | undefined;
			if (task.type === "npm" && task.script) {
				const where = task.path ? join(root, task.path) : root;
				command = shellLine([packageManager(root, where), "run", task.script]);
				configurations.push(taskConfiguration(name, file, root, command, task.path ? where : cwd, options, task, env));
				continue;
			}
			if (task.type !== "shell" && task.type !== "process") continue;
			command = taskCommand(task, root, env);
			if (!command) continue;
			configurations.push(taskConfiguration(name, file, root, command, cwd, options, task, env));
		} catch (error) {
			if (!(error instanceof Unresolved)) throw error;
			problems.push(`${name} is left out: it uses ${error.message}, which Castro has no value for`);
		}
	}
	return found({ configurations, problems });
}

function taskConfiguration(
	name: string,
	file: string,
	root: string,
	command: string,
	cwd: string,
	options: TaskOptions,
	task: Task,
	env: NodeJS.ProcessEnv,
): RunConfiguration {
	const dependsOn = typeof task.dependsOn === "string" ? [task.dependsOn] : (task.dependsOn ?? []);
	const endsPattern = task.isBackground ? backgroundEndsPattern(task.problemMatcher) : undefined;
	return {
		name,
		source: shown(root, file),
		command,
		cwd,
		env: resolvedEnv(options.env, root, env),
		after: dependsOn.filter((label) => typeof label === "string").map((label) => `task:${label}`),
		...(endsPattern ? { ready: { log: endsPattern } } : {}),
	};
}

/** A shell or process task's command line, with its arguments quoted as VS Code quotes them. */
function taskCommand(task: Task, root: string, env: NodeJS.ProcessEnv): string | undefined {
	const command = quotedValue(task.command);
	if (!command) return undefined;
	const args = (task.args ?? []).map((arg) => resolveVariables(quotedValue(arg) ?? "", root, env));
	const program = resolveVariables(command, root, env);
	// A shell task's command is shell text, as VS Code hands it to the shell; a process task's is one program.
	const first = task.type === "shell" ? program : shellQuote(program);
	return [first, ...args.map(shellQuote)].join(" ");
}

function quotedValue(value: Quoted | undefined): string | undefined {
	if (typeof value === "string") return value;
	if (value && typeof value === "object") {
		return Array.isArray(value.value) ? value.value.join(" ") : value.value;
	}
	return undefined;
}

/** The pattern that ends a background task's starting, from its problem matcher, when it gives one inline. */
function backgroundEndsPattern(matcher: unknown): string | undefined {
	for (const one of Array.isArray(matcher) ? matcher : [matcher]) {
		const ends = (one as { background?: { endsPattern?: unknown } } | undefined)?.background?.endsPattern;
		if (typeof ends === "string") return ends;
		const regexp = (ends as { regexp?: unknown } | undefined)?.regexp;
		if (typeof regexp === "string") return regexp;
	}
	return undefined;
}

/** The run configurations and groups of .vscode/launch.json. */
export function launchConfigurations(root: string, file: string, text: string, env: NodeJS.ProcessEnv): Found {
	let launchFile: {
		configurations?: LaunchConfiguration[];
		compounds?: { name?: string; configurations?: unknown[] }[];
	};
	try {
		launchFile = parseJsonc(text) as typeof launchFile;
	} catch (error) {
		return found({ problems: [`${shown(root, file)} could not be read: ${firstLine(error)}`] });
	}
	const configurations: RunConfiguration[] = [];
	const problems: string[] = [];
	for (const raw of launchFile.configurations ?? []) {
		const launch: LaunchConfiguration = { ...raw, ...raw.osx };
		if (!launch.name || launch.request !== "launch") continue;
		const name = `launch:${launch.name}`;
		try {
			const command = launchCommand(launch, root, env);
			if (!command) continue;
			const ready: Readiness | undefined = launch.serverReadyAction?.pattern
				? { log: launch.serverReadyAction.pattern }
				: undefined;
			configurations.push({
				name,
				source: shown(root, file),
				command,
				cwd: folder(launch.cwd, root, env) ?? root,
				env: resolvedEnv(launch.env, root, env),
				after: launch.preLaunchTask ? [`task:${launch.preLaunchTask}`] : [],
				...(ready ? { ready } : {}),
			});
		} catch (error) {
			if (!(error instanceof Unresolved)) throw error;
			problems.push(`${name} is left out: it uses ${error.message}, which Castro has no value for`);
		}
	}
	const groups: RunGroup[] = (launchFile.compounds ?? [])
		.filter((compound) => compound.name)
		.map((compound) => ({
			name: `launch:${compound.name}`,
			source: shown(root, file),
			runs: (compound.configurations ?? [])
				.map((entry) => (typeof entry === "string" ? entry : (entry as { name?: unknown })?.name))
				.filter((entry): entry is string => typeof entry === "string")
				.map((entry) => `launch:${entry}`),
		}));
	return found({ configurations, groups, problems });
}

/**
 * A .NET or Node launch configuration's command line, without the debugger, from the C# Dev Kit's project or .NET's
 * program, or Node's runtime and program; undefined for other kinds.
 */
function launchCommand(launch: LaunchConfiguration, root: string, env: NodeJS.ProcessEnv): string | undefined {
	const resolve = (value: string) => resolveVariables(value, root, env);
	const args = typeof launch.args === "string" ? [launch.args] : (launch.args ?? []);
	if (launch.type === "dotnet" && launch.projectPath) {
		return shellLine(["dotnet", "run", "--project", resolve(launch.projectPath), ...args.map(resolve)]);
	}
	if (launch.type === "coreclr") {
		if (!launch.program) return undefined;
		const program = resolve(launch.program);
		const words = program.endsWith(".dll") ? ["dotnet", program] : [program];
		return shellLine([...words, ...args.map(resolve)]);
	}
	if (launch.type === "node" || launch.type === "pwa-node") {
		const runtime = launch.runtimeExecutable ? resolve(launch.runtimeExecutable) : "node";
		const words = [runtime, ...(launch.runtimeArgs ?? []).map(resolve)];
		if (launch.program) words.push(resolve(launch.program));
		else if (!launch.runtimeExecutable) return undefined;
		return shellLine([...words, ...args.map(resolve)]);
	}
	return undefined;
}

function folder(value: string | undefined, root: string, env: NodeJS.ProcessEnv): string | undefined {
	if (!value) return undefined;
	const resolved = resolveVariables(value, root, env);
	return isAbsolute(resolved) ? resolved : join(root, resolved);
}

function resolvedEnv(
	values: Record<string, unknown> | undefined,
	root: string,
	env: NodeJS.ProcessEnv,
): Record<string, string> {
	const resolved: Record<string, string> = {};
	for (const [name, value] of Object.entries(values ?? {})) {
		if (typeof value === "string") resolved[name] = resolveVariables(value, root, env);
		else if (typeof value === "number" || typeof value === "boolean") resolved[name] = String(value);
	}
	return resolved;
}
