#!/usr/bin/env node
// Prints every key this pane receives, after asking for the Kitty keyboard protocol the way Neovim and pi do.
// Shows whether a Cmd chord survives WezTerm and herdr before any real app is involved. Quit with q.
import { appendFileSync } from "node:fs";

const LOG = process.env.CASTRO_EXP_LOG;
const MODIFIERS = ["shift", "alt", "ctrl", "super", "hyper", "meta", "capslock", "numlock"];
const FUNCTION_KEYS = { 11: "f1", 12: "f2", 13: "f3", 14: "f4", 15: "f5", 17: "f6", 18: "f7", 19: "f8", 20: "f9", 21: "f10", 23: "f11", 24: "f12" };
const LETTER_KEYS = { P: "f1", Q: "f2", R: "f3", S: "f4", A: "up", B: "down", C: "right", D: "left", H: "home", F: "end" };

function modifierNames(field) {
	const bits = Number(field ?? 1) - 1;
	return MODIFIERS.filter((_, i) => bits & (1 << i));
}

function describe(seq) {
	let m = /^\x1b\[(\d+)(?::\d*)*(?:;(\d+)(?::(\d))?)?u$/.exec(seq);
	if (m) return [...modifierNames(m[2]), String.fromCodePoint(Number(m[1]))].join("+");
	m = /^\x1b\[(\d+)(?:;(\d+))?~$/.exec(seq);
	if (m) return [...modifierNames(m[2]), FUNCTION_KEYS[m[1]] ?? `~${m[1]}`].join("+");
	m = /^\x1b\[1;(\d+)([A-Z])$/.exec(seq);
	if (m) return [...modifierNames(m[1]), LETTER_KEYS[m[2]] ?? m[2]].join("+");
	m = /^\x1b\[\?(\d+)u$/.exec(seq);
	if (m) return `(terminal confirms Kitty keyboard, flags ${m[1]})`;
	return "(legacy encoding)";
}

function visible(seq) {
	return [...seq].map((c) => (c === "\x1b" ? "ESC" : c < " " ? `^${String.fromCharCode(c.charCodeAt(0) + 64)}` : c)).join("");
}

function record(line) {
	process.stdout.write(`${line}\r\n`);
	if (LOG) appendFileSync(LOG, `keylog ${line}\n`);
}

process.stdin.setRawMode(true);
process.stdin.resume();
// Query support, then push "disambiguate escape codes", the flag Neovim's TUI enables.
process.stdout.write("\x1b[?u\x1b[>1u");
process.stdout.write("Press the Cmd shortcuts under test; q quits.\r\n");

const quit = () => {
	process.stdout.write("\x1b[<u");
	process.exit(0);
};

process.stdin.on("data", (chunk) => {
	// One read can hold several sequences; split before each ESC.
	for (const seq of chunk.toString("latin1").split(/(?=\x1b)/)) {
		if (seq === "q" || seq === "\x1b[113u" || seq === "\x03" || seq === "\x1b[99;5u") return quit();
		record(`${describe(seq).padEnd(28)} ${visible(seq)}`);
	}
});
