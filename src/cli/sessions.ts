// castro sessions: the orchestrator, full screen in any terminal, or in a herdr popup from its global shortcut; with
// --list, one line per open session.
import { getTerminalColorMode, ProcessTerminal, type TerminalColors, TuiAltScreen } from "@earendil-works/pi-tui";
import { log } from "../log.ts";
import { goToSession, resumeCommand, sessionActions } from "../sessions/actions.ts";
import { openSessions } from "../sessions/open-sessions.ts";
import { listLines } from "../sessions/overview.ts";
import { SessionsView } from "../sessions/sessions-view.ts";
import { fileSessionsSource } from "../sessions/source.ts";
import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";
import { Paint, palette } from "../tui/palette.ts";

const USAGE = "Usage: castro sessions [--list]";

export async function runSessions(args: string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(
			`${USAGE}\n\nEvery open session, by workspace, with those waiting for you first.\n  --list  one line per session, without the interactive screen`,
		);
		return;
	}
	const unknown = args.find((arg) => arg !== "--list");
	if (unknown) {
		console.error(`castro sessions: unknown option ${unknown}\n${USAGE}`);
		process.exitCode = 2;
		return;
	}
	if (args.includes("--list") || !process.stdin.isTTY || !process.stdout.isTTY) {
		const lines = listLines(openSessions());
		console.log(lines.length > 0 ? lines.join("\n") : "No open sessions.");
		return;
	}
	await showSessions();
}

function appearanceOf(colors: TerminalColors): "dark" | "light" {
	const background = colors.background;
	if (!background) return "dark";
	const luminance = (0.2126 * background.r + 0.7152 * background.g + 0.0722 * background.b) / 255;
	return luminance > 0.5 ? "light" : "dark";
}

/** The orchestrator, full screen, until you quit it or go to a session. */
async function showSessions(): Promise<void> {
	// It may stay open for long, as in a tab of its own, so an update keeps its version meanwhile.
	process.title = PROCESS_TITLE;
	recordRunningVersion();
	const terminal = new ProcessTerminal();
	const tui = new TuiAltScreen(terminal, false);
	let paint = new Paint(palette("dark"), getTerminalColorMode());
	let printed: string | undefined;
	let finish: () => void = () => {};
	const finished = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const view = new SessionsView({
		source: fileSessionsSource(),
		actions: sessionActions(async (record) => {
			const went = await goToSession(record);
			if (went.there) return { close: true };
			if (!record.herdr) {
				// Outside herdr there is no pane to go to: what resumes it is printed as you leave.
				printed = `"${record.session.title ?? "New session"}" runs as pid ${record.pid} in ${record.cwd}.\nOnce it quits, this resumes it:\n  ${resumeCommand(record)}`;
				return { close: true };
			}
			return { close: false, said: went.said };
		}),
		paint: () => paint,
		requestRender: () => tui.requestRender(),
		close: () => finish(),
		height: () => terminal.rows,
	});
	tui.setLayoutRoot(view);
	tui.setFocus(view);
	tui.start();
	void tui.queryTerminalColors({ timeoutMs: 150 }).then(
		(colors) => {
			paint = new Paint(palette(appearanceOf(colors)), getTerminalColorMode());
			tui.requestRender(true);
		},
		() => undefined,
	);
	log("sessions", "opened the orchestrator");
	await finished;
	view.dispose();
	// Back to the screen as it was, rather than the orchestrator's last frame left in your scrollback.
	tui.stop({ preserveScreen: true });
	if (printed) console.log(printed);
}
