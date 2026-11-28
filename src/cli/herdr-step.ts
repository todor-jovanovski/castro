// castro __herdr <step>: what the herdr plugin's actions, link handler and hooks run (herdr-plugin/herdr-plugin.toml),
// each in a process of its own, with what herdr tells a plugin's command in its environment. Not meant for people.
import { kindOf, openWithDefaultApp } from "../editor/open.ts";
import { thisCastroRuntime } from "../editor/runtime.ts";
import { HerdrApi, type HerdrPluginContext } from "../herdr/api.ts";
import { showEditor } from "../herdr/editor-pane.ts";
import { linkTarget } from "../herdr/links.ts";
import { bringBackEditors, tidyEditorServers } from "../herdr/tidy.ts";
import { log } from "../log.ts";
import { installLayout } from "../setup/install-layout.ts";
import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";
import { HERDR_STEP_COMMAND } from "./route.ts";

export async function runHerdrStep(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
	// An action can start an editor server, which an update must not remove the files of meanwhile.
	process.title = PROCESS_TITLE;
	recordRunningVersion();
	const [step] = args;
	const socket = env.HERDR_SOCKET_PATH;
	try {
		if (!socket) throw new Error("it runs only from herdr, which names its socket in HERDR_SOCKET_PATH");
		const api = new HerdrApi(socket);
		const context = pluginContext(env);
		switch (step) {
			case "open-editor":
			case "open-editor-beside":
				await reportFailure(api, () =>
					showEditor({ api, context, runtime: thisCastroRuntime(), beside: step === "open-editor-beside" }),
				);
				break;
			case "open-link":
				await reportFailure(api, () => openLink(api, context, env.HERDR_PLUGIN_CLICKED_URL ?? context.clicked_url));
				break;
			case "tidy":
				await tidyEditorServers(api, installLayout().home);
				break;
			case "startup": {
				const { home, launcher } = installLayout();
				try {
					await bringBackEditors(api, home, launcher);
				} finally {
					await tidyEditorServers(api, home);
				}
				break;
			}
			default:
				throw new Error(`no step ${step ?? ""}`);
		}
	} catch (error) {
		log("herdr", `castro ${HERDR_STEP_COMMAND} ${step ?? ""} failed: ${(error as Error).message}`);
		console.error((error as Error).message);
		process.exitCode = 1;
	}
	// A connection to an editor server too busy to answer must not keep herdr's command running, but what it said must
	// reach herdr's log first, which a pipe on macOS takes asynchronously.
	await new Promise((resolve) => process.stderr.write("", resolve));
	process.exit();
}

function pluginContext(env: NodeJS.ProcessEnv): HerdrPluginContext {
	try {
		return JSON.parse(env.HERDR_PLUGIN_CONTEXT_JSON ?? "{}") as HerdrPluginContext;
	} catch {
		return {};
	}
}

async function openLink(api: HerdrApi, context: HerdrPluginContext, link: string | undefined): Promise<void> {
	const target = link ? linkTarget(link) : undefined;
	if (!target) throw new Error(`Castro opens no file for the link ${link ?? "(none)"}`);
	const kind = kindOf(target.path);
	if (kind === "other") return openWithDefaultApp(target.path);
	await showEditor({ api, context, runtime: thisCastroRuntime(), beside: false, open: { target, kind } });
}

/** Runs what you asked for, and shows why it failed in herdr, since nothing else shows an action's output. */
async function reportFailure(api: HerdrApi, action: () => Promise<void>): Promise<void> {
	try {
		await action();
	} catch (error) {
		await api.request("notification.show", { title: "Castro", body: (error as Error).message }).catch(() => undefined);
		throw error;
	}
}
