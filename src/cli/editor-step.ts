// castro __editor <step>: what an editor server has Castro do for it, in a process of its own, so the editor server
// never waits on a download, a compile or herdr. Every folder is named on the command line, by the editor server that knows
// them; on success a step prints its result as JSON, and on failure what went wrong, for the editor to show.
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { compileParsers } from "../editor/plugins.ts";
import { ensureTool } from "../editor/tools/install.ts";
import { readToolLockfile } from "../editor/tools/lockfile.ts";
import { ensureMasonTool, ensureRegistry, registryFile } from "../editor/tools/mason.ts";
import { sendToAgent } from "../herdr/send.ts";
import { log } from "../log.ts";
import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";
import { EDITOR_STEP_COMMAND } from "./route.ts";

export async function runEditorStep(args: string[]): Promise<void> {
	// An install or a compile can outlast an update, which must not remove this version's files meanwhile.
	process.title = PROCESS_TITLE;
	recordRunningVersion();
	const [step, ...rest] = args;
	const { values, positionals } = parseArgs({
		args: rest,
		allowPositionals: true,
		options: {
			"config-home": { type: "string" },
			"tools-dir": { type: "string" },
			plugins: { type: "string" },
			neovim: { type: "string" },
			socket: { type: "string" },
			send: { type: "string" },
		},
	});
	try {
		const configHome = required(values["config-home"], "--config-home");
		const toolsDir = required(values["tools-dir"], "--tools-dir");
		const installer = { toolsDir, configHome, node: process.execPath, log: (line: string) => log("editor", line) };
		const masonInstaller = () => ({
			...installer,
			configHome,
			neovim: required(values.neovim, "--neovim"),
			plugins: required(values.plugins, "--plugins"),
		});
		switch (step) {
			case "ensure-tools": {
				const lockfile = readToolLockfile(configHome);
				const folders: Record<string, string> = {};
				for (const name of positionals) {
					const tool = lockfile.tools[name];
					if (!tool) throw new Error(`Castro's tool lockfile pins no ${name}`);
					folders[name] = await ensureTool(installer, name, tool);
				}
				console.log(JSON.stringify(folders));
				break;
			}
			case "ensure-registry": {
				const registry = await ensureRegistry(masonInstaller(), readToolLockfile(configHome).registry);
				console.log(JSON.stringify({ registry: registryFile(registry) }));
				break;
			}
			case "ensure-mason": {
				const lockfile = readToolLockfile(configHome);
				const folders: Record<string, string> = {};
				for (const name of positionals)
					folders[name] = await ensureMasonTool(masonInstaller(), lockfile.registry, name);
				console.log(JSON.stringify(folders));
				break;
			}
			case "compile-parsers": {
				const neovim = required(values.neovim, "--neovim");
				const plugins = required(values.plugins, "--plugins");
				await compileParsers({ ...installer, neovim, configHome }, plugins, positionals);
				console.log(JSON.stringify(positionals));
				break;
			}
			case "send-to-agent": {
				const message = await sendToAgent(
					required(values.socket, "--socket"),
					required(values.send, "--send"),
					homedir(),
				);
				console.log(JSON.stringify({ message: message ?? null }));
				break;
			}
			default:
				throw new Error(`castro ${EDITOR_STEP_COMMAND}: no step ${step ?? ""}`);
		}
	} catch (error) {
		const message = (error as Error).message;
		log("editor", `${step} ${positionals.join(" ")} failed: ${message}`);
		console.error(message);
		process.exitCode = 1;
	}
}

function required(value: string | undefined, option: string): string {
	if (!value) throw new Error(`castro ${EDITOR_STEP_COMMAND} needs ${option}`);
	return value;
}
