import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { Paint, palette } from "../tui/palette.ts";
import { BackgroundView } from "./background-view.ts";
import type { BackgroundCommand } from "./commands.ts";

const NOW = 1_000_000;

function command(id: string, state: BackgroundCommand["state"], text: string, exitCode?: number): BackgroundCommand {
	return {
		id,
		command: text,
		cwd: "/tmp",
		started: NOW - 192_000,
		ended: state === "running" ? undefined : NOW - 1000,
		state,
		exitCode,
		log: `/tmp/${id}.log`,
		size: 0,
		moved: id === "bg1",
	};
}

const commands = [
	command("bg3", "exited", "npm test", 1),
	command("bg2", "running", "gh pr checks 23 --watch"),
	command("bg1", "stopped", "npm run dev"),
];

const tails: Record<string, string> = {
	bg2: "\x1b[32mCI\x1b[0m running\nwaiting 10%\rwaiting 90%\n",
	bg3: "FAIL src/x.test.ts\n",
};

function view() {
	const stopped: string[] = [];
	let closed = false;
	const shown = new BackgroundView({
		source: {
			commands: () => commands,
			tail: (id) => tails[id] ?? "",
			stop: async (id) => {
				stopped.push(id);
			},
			watch: () => () => {},
		},
		paint: () => new Paint(palette("dark"), "truecolor"),
		requestRender: () => {},
		close: () => {
			closed = true;
		},
		height: () => 24,
		now: () => NOW,
	});
	return {
		shown,
		stopped,
		closed: () => closed,
		screen: () => shown.render(90).map((line) => stripTerminalSequences(line).trimEnd()),
	};
}

describe("BackgroundView", () => {
	it("lists the commands, with the first running one selected and its output as plain lines", () => {
		const { shown, screen } = view();
		const lines = screen();
		shown.dispose();
		expect(lines[0]).toMatch(/◆ castro background +1 running · 2 ended$/);
		expect(lines).toContainEqual(expect.stringMatching(/^ {3}✗ bg3 +exited 1 +\$ npm test +3m 11s$/));
		expect(lines).toContainEqual(expect.stringMatching(/^ ▌ . bg2 +running +\$ gh pr checks 23 --watch +3m 12s$/));
		expect(lines).toContainEqual(expect.stringMatching(/^ {3}■ bg1 +stopped +\$ npm run dev +moved · 3m 11s$/));
		expect(lines).toContain("   CI running");
		expect(lines).toContain("   waiting 90%");
		expect(lines.at(-1)).toBe(" ↑↓ select · s stop · q close");
	});

	it("moves the selection, stops only a running command, and closes on q", async () => {
		const { shown, screen, stopped, closed } = view();
		shown.handleInput("s");
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(stopped).toEqual(["bg2"]);
		shown.handleInput("k");
		expect(screen()).toContain("   FAIL src/x.test.ts");
		shown.handleInput("s");
		expect(stopped).toEqual(["bg2"]);
		expect(screen().at(-1)).toMatch(/bg3 is not running$/);
		shown.handleInput("q");
		expect(closed()).toBe(true);
		shown.dispose();
	});
});
