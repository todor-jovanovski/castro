// Background commands in words and lines, as the agent, its messages and the screens tell of them.
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { BackgroundCommand, StoppedBy } from "./commands.ts";

/** A length of time, briefly: 4s, 3m 12s, 1h 05m. */
export function duration(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Who stopped a command, as the agent reads it: the agent is "you" to itself. */
const STOPPED_BY: Record<StoppedBy, string> = {
	you: "by the user",
	agent: "by you",
	timeout: "by its timeout",
	quit: "as the agent quit",
};

/** How a command stands, briefly: running for 3m 12s, exited with code 1 after 4m 52s, stopped by you after 10s. */
export function stateText(command: BackgroundCommand, now: number): string {
	const took = duration((command.ended ?? now) - command.started);
	switch (command.state) {
		case "running":
			return `running for ${took}`;
		case "exited":
			return `exited with code ${command.exitCode} after ${took}`;
		case "stopped":
			return `stopped ${STOPPED_BY[command.stoppedBy ?? "you"]} after ${took}`;
		case "failed":
			return `failed to start: ${command.error}`;
	}
}

/**
 * One line about a command for the agent: its id, how it stands, its process while it runs, which the debug tool
 * attaches to, and what it runs.
 */
export function describeCommand(command: BackgroundCommand, now: number): string {
	const moved = command.moved ? ", moved from the foreground" : "";
	const pid = command.state === "running" && command.pid ? `, process ${command.pid}` : "";
	return `${command.id}: ${stateText(command, now)}${moved}${pid}: $ ${command.command}`;
}

/**
 * Output as plain text: without the terminal's escape sequences, and with each line as a terminal would leave it after
 * a carriage return, as progress bars redraw their line.
 */
export function plainOutput(output: string): string {
	return (
		stripTerminalSequences(output)
			.split("\n")
			.map((line) => {
				const redrawn = line.replace(/\r+$/, "");
				return redrawn.slice(redrawn.lastIndexOf("\r") + 1);
			})
			.join("\n")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: what is left of control characters, but tabs and newlines.
			.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
	);
}

/** The last lines of a text, without the empty ones it ends with. */
export function lastLines(output: string, count: number): string {
	const lines = output.replace(/\n+$/, "").split("\n");
	return lines.slice(-count).join("\n");
}
