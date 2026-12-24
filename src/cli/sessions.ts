// castro sessions: the orchestrator, full screen in any terminal, or in a herdr popup from its global shortcut; with
// --list, one line per open session.
import { getTerminalColorMode, ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { log } from "../log.ts";
import { goToSession, outsideHerdr, sessionActions } from "../sessions/actions.ts";
import { confirmOpenSessions, openSessions } from "../sessions/open-sessions.ts";
import { listLines } from "../sessions/overview.ts";
import { SessionsView } from "../sessions/sessions-view.ts";
import { fileSessionsSource } from "../sessions/source.ts";
import { projectTasks } from "../sessions/task-start.ts";
import { readSettings } from "../settings.ts";
import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";
import { standStill } from "../tui/motion.ts";
import { Paint, tonesOf } from "../tui/tones.ts";

const USAGE = "Usage: castro sessions [--list]";
/** How long the terminal has to say what its colors are, before it is taken to be dark. */
const COLORS_MS = 200;

export async function runSessions(args: string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(
			`${USAGE}\n\nEvery open session, by workspace, with those waiting for you first, and the open tasks no session works on.\n  --list  one line per session and task, without the interactive screen`,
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
		await confirmOpenSessions();
		const lines = listLines(openSessions(), projectTasks());
		console.log(lines.length > 0 ? lines.join("\n") : "No open sessions.");
		return;
	}
	await showSessions();
}

/** The orchestrator, full screen, until you quit it or go to a session. */
async function showSessions(): Promise<void> {
	// It may stay open for long, as in a tab of its own, so an update keeps its version meanwhile.
	process.title = PROCESS_TITLE;
	recordRunningVersion();
	if (!readSettings().settings.look.motion) standStill();
	const terminal = new ProcessTerminal();
	const tui = new TuiAltScreen(terminal, false);
	let paint = new Paint(tonesOf({}), getTerminalColorMode());
	let printed: string | undefined;
	let isClosed = false;
	let finish: () => void = () => {};
	const finished = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const view = new SessionsView({
		source: fileSessionsSource(),
		actions: sessionActions(
			async (record) => {
				const went = await goToSession(record);
				if (went.there) return { close: true };
				if (!record.herdr) {
					// Outside herdr there is no pane to go to: what resumes it is printed as you leave, to copy.
					printed = outsideHerdr(record);
					return { close: true };
				}
				return { close: false, said: went.said };
			},
			(started) => {
				// Outside herdr, the command that starts the agent is printed as you leave, to copy.
				printed = started.said;
				return { close: true };
			},
		),
		paint: () => paint,
		requestRender: () => tui.requestRender(),
		close: () => finish(),
		height: () => terminal.rows,
		fills: true,
	});
	tui.setFocus(view);
	tui.start();
	// Drawn once the terminal's colors are known, so it does not change color as it opens.
	void tui
		.queryTerminalColors({ timeoutMs: COLORS_MS })
		.then(
			(colors) => {
				paint = new Paint(tonesOf(colors), getTerminalColorMode());
			},
			() => undefined,
		)
		.then(() => {
			if (isClosed) return;
			tui.setLayoutRoot(view);
			tui.requestRender(true);
		});
	log("sessions", "opened the orchestrator");
	await finished;
	isClosed = true;
	view.dispose();
	// Back to the screen as it was, rather than the orchestrator's last frame left in your scrollback.
	tui.stop({ preserveScreen: true });
	if (printed) console.log(printed);
}
