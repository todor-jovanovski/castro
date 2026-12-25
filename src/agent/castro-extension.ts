import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { reportToCasterm } from "../casterm/reporting.ts";
import { askBeforeEditing, editAsker } from "./ask-before-editing.ts";
import { registerAskTool } from "./ask-tool.ts";
import { backgroundInterface } from "./background.ts";
import { takePackageNotices } from "./castro-package-installs.ts";
import { checkpointTurns } from "./checkpoint-turns.ts";
import { agentAndEditor } from "./editor.ts";
import { registerFileTools } from "./file-tools.ts";
import { handoffs } from "./handoff.ts";
import { historyInterface } from "./history.ts";
import { lessonsInterface } from "./lessons.ts";
import { castroLook } from "./look/extension.ts";
import { linkedMarkdown } from "./markdown.ts";
import { sessionMemory } from "./memory.ts";
import { openSession } from "./open-session.ts";
import { releaseNotice } from "./release-notice.ts";
import { restartCommands } from "./restart.ts";
import { reviewInterface } from "./review.ts";
import { secondWriter } from "./second-writer.ts";
import { sessionsCommand } from "./sessions-command.ts";
import { tasksInterface } from "./tasks.ts";
import { usageCommand } from "./usage-command.ts";
import { trackUsage } from "./usage-tracking.ts";

/** Castro's code inside pi, written as an ordinary pi extension (ADR-0014). */
export function castroExtension(pi: ExtensionAPI): void {
	reportToCasterm(pi);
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
	agentAndEditor(pi);
	linkedMarkdown(pi);
	registerFileTools(pi, editAsker);
	askBeforeEditing(pi);
	registerAskTool(pi);
	// After the location line's, which its line goes before.
	reviewInterface(pi);
	// After the other handlers of a run's end, as the finishing dialog's, which leaves its question for the handoffs to
	// ask once they have decided, and of your messages, as the location line's, which a message held for the continued
	// session keeps.
	handoffs(pi);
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
