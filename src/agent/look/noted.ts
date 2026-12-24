// What Castro itself says in the transcript, as a briefing, a handoff or a background command's end: one line behind a
// mark in the gutter, and the whole of it below once you open it.
import { type Component, stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Tones } from "../../tui/tones.ts";

export interface Note {
	sign?: string;
	/** The sign's color; faint where none is given. */
	ink?: keyof Omit<Tones, "dark">;
	/** What it is, as Briefing. */
	name: string;
	/** What there is to say of it in the same line. */
	says?: string;
	/** A command it is about. */
	command?: string;
	/** All of it, shown once it is opened; as it is where it is plain, as a command's output, and else as Markdown. */
	text?: string;
	isPlain?: boolean;
	isOpen?: boolean;
	/** Whether the landing shows what it tells, so it need not stand below that too. */
	isOnLanding?: boolean;
}

export class Noted implements Component {
	readonly note: Note;

	constructor(note: Note) {
		this.note = note;
	}

	invalidate(): void {}

	/** Its lines where Castro does not draw the page, as in pi's export. */
	render(): string[] {
		const { sign = "◇", name, says, command, text, isOpen } = this.note;
		const head = ` ${sign} ${[name, says, command && `$ ${command}`].filter(Boolean).join("  ")}`;
		return isOpen && text ? [head, ...text.split("\n").map((line) => `   ${stripTerminalSequences(line)}`)] : [head];
	}
}
