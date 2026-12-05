// /sessions in the agent: the orchestrator over the transcript, for agents outside herdr, whose global shortcut opens
// it in a popup, and for a look without leaving the agent. An agent it starts on a task outside herdr is told of as
// the command that starts it.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { goToSession, sessionActions } from "../sessions/actions.ts";
import { SessionsView } from "../sessions/sessions-view.ts";
import { fileSessionsSource } from "../sessions/source.ts";
import { Paint, palette } from "../tui/palette.ts";
import { showOwnOverlay } from "./own-overlays.ts";

/** How much of the terminal's height the orchestrator takes over the transcript. */
const HEIGHT_SHARE = 0.8;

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
					(tui, theme, _keybindings, done) =>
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
							paint: () => new Paint(palette(theme.appearance), theme.getColorMode()),
							requestRender: () => tui.requestRender(),
							close: () => done(),
							height: () => Math.max(8, Math.floor(tui.terminal.rows * HEIGHT_SHARE)),
							here: process.pid,
							framed: true,
						}),
					{ overlay: true, overlayOptions: { width: "90%", maxHeight: `${HEIGHT_SHARE * 100}%`, anchor: "center" } },
				),
			);
		},
	});
}
