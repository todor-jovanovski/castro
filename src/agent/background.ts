// Background commands in the agent's interface (the spec's "Background commands"): their end reaches the session that
// started them as a message, which starts a turn when the agent is idle; Down in an empty message editor, or
// /background, shows them; a key moves the command the agent runs to the background; and they stop as the
// agent quits, since they are its children (ADR-0011).
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import { BackgroundView } from "../background/background-view.ts";
import type { BackgroundCommand } from "../background/commands.ts";
import { lastLines, plainOutput, stateText } from "../background/describe.ts";
import { BACKGROUND_MESSAGE, type BackgroundEndDetails } from "../history/entries.ts";
import { log } from "../log.ts";
import { MOVE_TO_BACKGROUND } from "./agent-keys.ts";
import { editorHasFocus } from "./agent-tui.ts";
import { backgroundCommands, waitedOn } from "./background-tools.ts";
import { handoffUnderWay, onHandoffEnd } from "./handoff.ts";
import { Noted } from "./look/noted.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay } from "./own-overlays.ts";

/** How many lines of its output the message of a command's end carries. */
const END_LINES = 20;

interface EndDetails extends BackgroundEndDetails {
	state: BackgroundCommand["state"];
}

const shared: {
	runtime?: { pi: ExtensionAPI; ctx: ExtensionContext };
	/** The commands that ended while pi replaced the session or a handoff was under way, told once either is done. */
	endedBetween: BackgroundCommand[];
	listening: boolean;
} = { endedBetween: [], listening: false };

/** Tells the session that started a command of its end, unless the agent stopped it or waits on it. */
function reportEnd(ended: BackgroundCommand): void {
	// As it is now: a handoff since its end may have given it to the session that carries on.
	const command = backgroundCommands().get(ended.id) ?? ended;
	if (command.stoppedBy === "agent" || command.stoppedBy === "quit" || waitedOn.has(command.id)) return;
	const runtime = shared.runtime;
	// During a handoff, it waits for the session that goes on, which carries on the work it was part of.
	if (!runtime || handoffUnderWay()) {
		shared.endedBetween.push(command);
		return;
	}
	const { pi, ctx } = runtime;
	const said = stateText(command, Date.now());
	log("background", `${command.id} ${said}: ${command.command}`);
	if (command.session && command.session !== ctx.sessionManager.getSessionId()) {
		if (ctx.hasUI) ctx.ui.notify(`Background command ${command.id} ${said}: $ ${command.command}`, "info");
		return;
	}
	const tail = lastLines(plainOutput(backgroundCommands().tail(command.id)), END_LINES);
	const byYou = command.stoppedBy === "you";
	// A command you stopped is told without starting a turn; one that ended on its own, or by its timeout, may need the
	// agent at once.
	const content = [
		`Background command ${command.id} ${said}.`,
		`$ ${command.command}`,
		tail ? `Its last lines:\n${tail}` : "It wrote no output.",
		`Full output: ${command.log}`,
	].join("\n");
	const details: EndDetails = { id: command.id, command: command.command, state: command.state, said, tail };
	pi.sendMessage(
		{ customType: BACKGROUND_MESSAGE, content, display: true, details },
		{ triggerTurn: !byYou, deliverAs: "steer" },
	);
}

/** Shows the background commands over the transcript, until you close them. */
async function showBackground(ctx: ExtensionContext): Promise<void> {
	const commands = backgroundCommands();
	await showOwnOverlay(() =>
		ctx.ui.custom<void>(
			(tui, _theme, _keybindings, done) =>
				rising(
					tui,
					new BackgroundView({
						source: {
							commands: () => commands.list(),
							tail: (id) => commands.tail(id),
							stop: (id) => commands.stop(id, "you"),
							watch: (changed) => commands.onChange(changed),
						},
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						close: () => done(),
						height: () => sheetHeight(tui.terminal.rows, 10),
					}),
				),
			SHEET,
		),
	);
}

/** Down in an empty message editor shows the background commands, when there are any. */
function downShowsBackground(ctx: ExtensionContext): void {
	let showing = false;
	ctx.ui.onTerminalInput((data) => {
		if (showing || !matchesKey(data, "down") || backgroundCommands().list().length === 0) return undefined;
		const editor = editorHasFocus() as
			| (ReturnType<typeof editorHasFocus> & { isShowingAutocomplete?(): boolean })
			| undefined;
		if (editor?.getText() !== "" || editor.isShowingAutocomplete?.()) return undefined;
		showing = true;
		void showBackground(ctx).finally(() => {
			showing = false;
		});
		return { consume: true };
	});
}

let exiting = false;

export function backgroundInterface(pi: ExtensionAPI): void {
	pi.registerMessageRenderer<EndDetails>(BACKGROUND_MESSAGE, (message, options) => {
		const details = message.details;
		if (!details) return undefined;
		const ok = details.state === "exited" && details.said.startsWith("exited with code 0 ");
		return new Noted({
			sign: "●",
			ink: ok ? "done" : details.state === "stopped" ? "faint" : "failed",
			name: `${details.id} ${details.said}`,
			command: details.command,
			text: details.tail,
			isPlain: true,
			isOpen: options.expanded,
		});
	});

	pi.registerCommand("background", {
		description: "The commands running in the background: their output, and stopping them",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				const now = Date.now();
				const listed = backgroundCommands().list();
				ctx.ui.notify(
					listed.length === 0
						? "No commands run in the background."
						: listed.map((command) => `${command.id} ${stateText(command, now)}: $ ${command.command}`).join("\n"),
					"info",
				);
				return;
			}
			await showBackground(ctx);
		},
	});

	pi.registerShortcut(MOVE_TO_BACKGROUND, {
		description: "Move the command the agent runs to the background, where it runs on while the agent goes on",
		handler: (ctx) => {
			const moved = backgroundCommands().moveForegroundToBackground();
			for (const command of moved) log("background", `you moved ${command.command} to the background as ${command.id}`);
			if (moved.length === 0 && ctx.hasUI)
				ctx.ui.notify("No command runs in the foreground to move to the background", "info");
		},
	});

	pi.on("session_start", (_event, ctx) => {
		shared.runtime = { pi, ctx };
		if (ctx.mode === "tui") downShowsBackground(ctx);
		for (const command of shared.endedBetween.splice(0)) reportEnd(command);
		if (shared.listening) return;
		shared.listening = true;
		backgroundCommands().onEnd(reportEnd);
		onHandoffEnd(() => {
			for (const command of shared.endedBetween.splice(0)) reportEnd(command);
		});
		// Synchronous, so no command outlives an agent that exits without its shutdown.
		process.once("exit", () => {
			exiting = true;
			backgroundCommands().killAll();
			backgroundCommands().removeLogs();
		});
	});

	pi.on("session_shutdown", async (event) => {
		// Its context goes stale as pi replaces the session.
		if (shared.runtime?.pi === pi) shared.runtime = undefined;
		if (event.reason !== "quit" || exiting) return;
		const running = backgroundCommands().running();
		if (running > 0) log("background", `stopping ${running} background commands, as the agent quits`);
		await backgroundCommands().stopAll();
		backgroundCommands().removeLogs();
	});
}
