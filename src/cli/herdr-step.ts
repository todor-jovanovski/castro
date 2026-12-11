// castro __herdr <step>: what the herdr plugin's actions, link handler and hooks run (herdr-plugin/herdr-plugin.toml),
// each in a process of its own, with what herdr tells a plugin's command in its environment. Not meant for people.
import { kindOf, openWithDefaultApp } from "../editor/open.ts";
import { thisCastroRuntime } from "../editor/runtime.ts";
import { pickModelInAgent, reviewInAgent, switchEditorAgent } from "../herdr/agent-pane.ts";
import { HerdrApi, type HerdrPluginContext } from "../herdr/api.ts";
import { showEditor } from "../herdr/editor-pane.ts";
import { linkTarget } from "../herdr/links.ts";
import { HERDR_PLUGIN_ID, SESSIONS_PANE_ENTRYPOINT } from "../herdr/place.ts";
import { checkHerdrPlugin, herdrCli } from "../herdr/plugin.ts";
import { bringBackEditors, tidyEditorServers } from "../herdr/tidy.ts";
import { thisKeysRuntime } from "../keymap/runtime.ts";
import { checkHerdrKeys } from "../keymap/write.ts";
import { log } from "../log.ts";
import { goToRuns, restartFromShortcut } from "../runs/shortcuts.ts";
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
		// What an action did, from where, by a shortcut or not, for Castro's log.
		const did = (outcome: string) =>
			log(
				"herdr",
				`${step} from ${context.focused_pane_id ?? "no pane"}, by ${context.invocation_source ?? "herdr"}: ${outcome}`,
			);
		switch (step) {
			case "open-editor":
			case "open-editor-beside":
				did(
					await reportFailure(api, () =>
						showEditor({ api, context, runtime: thisCastroRuntime(), beside: step === "open-editor-beside" }),
					),
				);
				break;
			case "switch-editor-agent":
				did(await reportFailure(api, () => switchEditorAgent({ api, context, runtime: thisCastroRuntime() })));
				break;
			case "go-to-file":
			case "search-everywhere":
			case "find-in-files":
				await reportFailure(api, () =>
					showEditor({ api, context, runtime: thisCastroRuntime(), beside: false, action: step }),
				);
				did("opened its picker in the editor");
				break;
			case "sessions":
				did(await reportFailure(api, () => openSessionsPopup(api)));
				break;
			case "switch-account":
				did(await reportFailure(api, () => pickModelInAgent({ api, context, runtime: thisCastroRuntime() })));
				break;
			case "review":
				did(await reportFailure(api, () => reviewInAgent({ api, context, runtime: thisCastroRuntime() })));
				break;
			case "runs":
				did(await reportFailure(api, () => goToRuns(api, context)));
				break;
			case "restart-run":
				did(await reportFailure(api, async () => restartFromShortcut(api, context)));
				break;
			case "open-link":
				did(
					await reportFailure(api, () => openLink(api, context, env.HERDR_PLUGIN_CLICKED_URL ?? context.clicked_url)),
				);
				break;
			case "tidy":
				await tidyEditorServers(api, installLayout().home);
				break;
			case "startup":
				await startup(api, env);
				break;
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

/**
 * When herdr starts: brings back the editors its restart ended, tells every editor server which workspaces are open,
 * and makes castro doctor's checks of the plugin's registration, which unlinks a plugin a rollback left registered
 * while herdr was not running, since herdr unlinks plugins only while it runs, and of Castro's section in herdr's
 * configuration, which herdr config reset-keys removes. Each runs whatever the others do.
 */
async function startup(api: HerdrApi, env: NodeJS.ProcessEnv): Promise<void> {
	const layout = installLayout();
	const steps = [
		() => bringBackEditors(api, layout.home, layout.launcher),
		() => tidyEditorServers(api, layout.home),
		async () => {
			const finding = await checkHerdrPlugin(layout, herdrCli(env));
			if (finding.fixed || !finding.ok) log("herdr", finding.message);
		},
		async () => {
			const finding = await checkHerdrKeys(thisKeysRuntime(env));
			if (finding.fixed || !finding.ok) log("keys", finding.message);
		},
	];
	let failure: unknown;
	for (const step of steps) {
		try {
			await step();
		} catch (error) {
			failure ??= error;
		}
	}
	if (failure) throw failure;
}

function pluginContext(env: NodeJS.ProcessEnv): HerdrPluginContext {
	try {
		return JSON.parse(env.HERDR_PLUGIN_CONTEXT_JSON ?? "{}") as HerdrPluginContext;
	} catch {
		return {};
	}
}

/** Opens a clicked link's file, and says where, for Castro's log. */
async function openLink(api: HerdrApi, context: HerdrPluginContext, link: string | undefined): Promise<string> {
	const target = link ? linkTarget(link) : undefined;
	if (!target) throw new Error(`Castro opens no file for the link ${link ?? "(none)"}`);
	const kind = kindOf(target.path);
	const where = `${target.path}${target.line === undefined ? "" : `:${target.line}`}`;
	if (kind === "other") {
		await openWithDefaultApp(target.path);
		return `opened ${where} in its default app`;
	}
	const shown = await showEditor({ api, context, runtime: thisCastroRuntime(), beside: false, open: { target, kind } });
	return `opened ${where} in the editor, and ${shown}`;
}

/**
 * Opens the orchestrator in a herdr popup over the pane you are in, which closes as you go to a session or quit it. The
 * manifest gives its size, and the request gives it too, since a popup is what this action is for.
 */
async function openSessionsPopup(api: HerdrApi): Promise<string> {
	await api.request("plugin.pane.open", {
		plugin_id: HERDR_PLUGIN_ID,
		entrypoint: SESSIONS_PANE_ENTRYPOINT,
		placement: "popup",
		width: "80%",
		height: "70%",
		focus: true,
	});
	return "opened the orchestrator in a popup";
}

/** Runs what you asked for, and shows why it failed in herdr, since nothing else shows an action's output. */
async function reportFailure<T>(api: HerdrApi, action: () => Promise<T>): Promise<T> {
	try {
		return await action();
	} catch (error) {
		await api.request("notification.show", { title: "Castro", body: (error as Error).message }).catch(() => undefined);
		throw error;
	}
}
