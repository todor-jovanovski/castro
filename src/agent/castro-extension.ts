import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { castermPlace } from "../casterm/api.ts";
import { paneReporting } from "../herdr/agent-reporting.ts";
import { checkHerdrPlugin, type Finding, herdrCli } from "../herdr/plugin.ts";
import { thisKeysRuntime } from "../keymap/runtime.ts";
import { checkHerdrKeys } from "../keymap/write.ts";
import { log } from "../log.ts";
import { installLayout } from "../setup/install-layout.ts";
import { askBeforeEditing } from "./ask-before-editing.ts";
import { registerAskTool } from "./ask-tool.ts";
import { backgroundInterface } from "./background.ts";
import { takePackageNotices } from "./castro-package-installs.ts";
import { checkpointTurns } from "./checkpoint-turns.ts";
import { agentAndEditor } from "./editor.ts";
import { callersEnvironment } from "./environment.ts";
import { handoffs } from "./handoff.ts";
import { historyInterface } from "./history.ts";
import { lessonsInterface } from "./lessons.ts";
import { castroLook } from "./look/extension.ts";
import { sessionMemory } from "./memory.ts";
import { openSession } from "./open-session.ts";
import { releaseNotice } from "./release-notice.ts";
import { restartCommands } from "./restart.ts";
import { reviewInterface } from "./review.ts";
import { runsInterface } from "./runs.ts";
import { secondWriter } from "./second-writer.ts";
import { sessionsCommand } from "./sessions-command.ts";
import { tasksInterface } from "./tasks.ts";
import { uiInterface } from "./ui.ts";
import { usageCommand } from "./usage-command.ts";
import { trackUsage } from "./usage-tracking.ts";

/** Castro's code inside pi, written as an ordinary pi extension (ADR-0014). */
export function castroExtension(pi: ExtensionAPI): void {
	paneReporting(pi);
	// Before the open session, which publishes the session's task as it starts, and the memory, whose briefing names the
	// task's branch first; lessons are the project's, which the session's task knows as it starts.
	tasksInterface(pi);
	lessonsInterface(pi);
	historyInterface(pi);
	sessionMemory(pi);
	openSession(pi);
	// After the task's handlers, as the session starts, since a turn's checkpoints record its task.
	checkpointTurns(pi);
	secondWriter(pi);
	trackUsage(pi);
	castroLook(pi);
	sessionsCommand(pi);
	usageCommand(pi);
	restartCommands(pi);
	backgroundInterface(pi);
	runsInterface(pi);
	uiInterface(pi);
	agentAndEditor(pi);
	askBeforeEditing(pi);
	registerAskTool(pi);
	// After the location line's, which its line goes before.
	reviewInterface(pi);
	// After the other handlers of a run's end, as the finishing dialog's, which leaves its question for the handoffs to
	// ask once they have decided, and of your messages, as the location line's, which a message held for the continued
	// session keeps.
	handoffs(pi);
	checkOnce(pi);
	releaseNotice(pi);
	packageNotices(pi);
}

/** Says what Castro found as pi resolved the packages, when the session starts and after each reload. */
function packageNotices(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		for (const { message, level } of takePackageNotices()) {
			if (ctx.mode === "tui") ctx.ui.notify(message, level);
			else console.error(message);
		}
	});
}

let checked = false;

/**
 * After the first agent session starts, makes castro doctor's checks of where Castro reaches into herdr in the
 * background: that herdr has the plugin registered from the current version, linking it again if not, as after herdr
 * is installed after Castro, and that Castro's section in herdr's configuration is there and current. The agent says
 * when it wrote that section again, or could not, since herdr config reset-keys takes your global shortcuts with it.
 */
function checkOnce(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (checked) return;
		checked = true;
		const env = callersEnvironment(process.env);
		// In Casterm nothing of herdr is used, so nothing of it is looked at.
		if (castermPlace(env)) return;
		const checks: [string, () => Promise<Finding>, boolean][] = [
			["herdr", () => checkHerdrPlugin(installLayout(), herdrCli(env)), false],
			["keys", () => checkHerdrKeys(thisKeysRuntime(env)), true],
		];
		for (const [component, check, notice] of checks) {
			check()
				.then((finding) => {
					if (!finding.fixed && finding.ok) return;
					log(component, finding.message);
					if (notice && ctx.mode === "tui") ctx.ui.notify(finding.message, finding.ok ? "info" : "warning");
				})
				.catch((error: Error) => log(component, `checking from the agent failed: ${error.message}`));
		}
	});
}
