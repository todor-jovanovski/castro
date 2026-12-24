// /sessions in the agent: the orchestrator over the transcript, for agents outside herdr, whose global shortcut opens
// it in a popup, and for a look without leaving the agent. An agent it starts on a task outside herdr is told of as
// the command that starts it.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { goToSession, sessionActions } from "../sessions/actions.ts";
import { SessionsView } from "../sessions/sessions-view.ts";
import { fileSessionsSource } from "../sessions/source.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay } from "./own-overlays.ts";

export function sessionsCommand(pi: ExtensionAPI): void {
	pi.registerCommand("sessions", {
		description:
			"Every open session, those waiting for you first, and every open task: go to a session, stop or message it, or start an agent on a task",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/sessions shows in the interactive mode; castro sessions --list lists them anywhere", "info");
				return;
			}
			await showOwnOverlay(() =>
				ctx.ui.custom<void>(
					(tui, _theme, _keybindings, done) =>
						rising(
							tui,
							new SessionsView({
								source: fileSessionsSource(),
								actions: sessionActions(
									async (record) => {
										if (record.pid === process.pid) return { close: true };
										const went = await goToSession(record);
										return { close: went.there, said: went.said };
									},
									(started) => {
										ctx.ui.notify(started.said, "info");
										return { close: true };
									},
								),
								paint: sheetPaint,
								requestRender: () => tui.requestRender(),
								close: () => done(),
								height: () => sheetHeight(tui.terminal.rows, 12),
								here: process.pid,
							}),
						),
					SHEET,
				),
			);
		},
	});
}
