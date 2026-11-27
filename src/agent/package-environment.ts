// Some pi packages find pi's folder themselves rather than through pi's getAgentDir: from the package.json that
// PI_PACKAGE_DIR points at, whose piConfig names the program and its folder as distributions built on pi set it, or
// from PI_CODING_AGENT_DIR, or as ~/.pi/agent when neither is set. Castro sets both variables to its own while it
// runs, so those packages keep their files in Castro's folder, and gives the commands you and the agent run the values
// castro was started with, so a pi started from Castro is your own pi, in its own folder.
import { delimiter, join } from "node:path";
import {
	type BashOperations,
	createBashToolDefinition,
	createLocalBashOperations,
	type ExtensionAPI,
	getAgentDir,
	getPackageDir,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { callersEnvironment, setForThisProcess } from "./environment.ts";

/** Points packages that find pi's folder themselves at Castro's. Called once pi is loaded, before any package is. */
export function pointPackagesAtCastro(): void {
	setForThisProcess("PI_PACKAGE_DIR", getPackageDir());
	setForThisProcess("PI_CODING_AGENT_DIR", getAgentDir());
}

/**
 * Runs the agent's bash commands and your ! commands in the environment castro was started with, through pi's own
 * shell execution: the bash tool with the spawn hook pi provides for changing a command's environment, and ! commands
 * through the user_bash event. Loaded as a replaceable extension, so a package of yours that replaces the bash tool
 * replaces this too.
 */
export function commandsInCallersEnvironment(pi: ExtensionAPI): void {
	pi.registerTool({
		...createBashToolDefinition(process.cwd()),
		// pi's tool selection still decides whether bash is active: by default it is, while --no-builtin-tools, --tools
		// and the defaultTools setting can leave it out, which a tool that registering activates would override.
		defaultActive: false,
		execute(toolCallId, params, signal, onUpdate, ctx) {
			// Built for each command, from the settings as they are, as pi builds its own bash tool.
			const shell = shellSettings(pi);
			const bash = createBashToolDefinition(ctx.cwd, {
				commandPrefix: shell.getShellCommandPrefix(),
				shellPath: shell.getShellPath(),
				spawnHook: (context) => ({ ...context, env: callersEnvironment(context.env) }),
			});
			return bash.execute(toolCallId, params, signal, onUpdate, ctx);
		},
	});

	pi.on("user_bash", () => {
		const local = createLocalBashOperations({ shellPath: shellSettings(pi).getShellPath() });
		const operations: BashOperations = {
			exec: (command, cwd, options) =>
				local.exec(command, cwd, { ...options, env: callersEnvironment(options.env ?? shellEnvironment()) }),
		};
		return { operations };
	});
}

/** The shell settings as pi reads them, with a path such as ~/bin/bash expanded. */
function shellSettings(pi: ExtensionAPI): SettingsManager {
	return SettingsManager.inMemory(pi.getSettings());
}

/**
 * The environment pi gives ! commands: Castro's, with pi's bin folder, where pi keeps tools such as fd and rg, first on
 * the PATH. pi builds it with getShellEnv, which its package does not export.
 */
function shellEnvironment(): NodeJS.ProcessEnv {
	const bin = join(getAgentDir(), "bin");
	const path = process.env.PATH ?? "";
	const withBin = path.split(delimiter).includes(bin) ? path : [bin, path].filter(Boolean).join(delimiter);
	return { ...process.env, PATH: withBin };
}
