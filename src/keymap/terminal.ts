// The terminal is one writer among several (the spec's "Keybindings"): WezTerm's comes first, and each other terminal
// gets its own once its Ctrl+Option chords are proven to reach herdr, Neovim and pi. In a terminal Castro cannot
// configure yet, castro keys and castro doctor say so, and which keys need what to arrive.
import { isFunctionKey, type Key, keyId } from "./keys.ts";

export type Terminal = { kind: "wezterm" } | { kind: "other"; name: string } | { kind: "unknown" };

/**
 * The terminal castro runs in, from what terminals tell the programs in them, which herdr passes on to its panes,
 * though it names itself in TERM_PROGRAM.
 */
export function currentTerminal(env: NodeJS.ProcessEnv): Terminal {
	if (env.TERM_PROGRAM === "WezTerm" || env.WEZTERM_PANE || env.WEZTERM_EXECUTABLE) return { kind: "wezterm" };
	if (env.GHOSTTY_RESOURCES_DIR || env.TERM_PROGRAM === "ghostty") return { kind: "other", name: "Ghostty" };
	if (env.KITTY_WINDOW_ID || env.TERM === "xterm-kitty") return { kind: "other", name: "kitty" };
	if (env.ALACRITTY_WINDOW_ID || env.ALACRITTY_SOCKET) return { kind: "other", name: "Alacritty" };
	if (env.ITERM_SESSION_ID || env.TERM_PROGRAM === "iTerm.app") return { kind: "other", name: "iTerm2" };
	if (env.TERM_PROGRAM === "Apple_Terminal") return { kind: "other", name: "Terminal" };
	if (env.TERM_PROGRAM === "vscode") return { kind: "other", name: "Visual Studio Code's terminal" };
	if (env.TERM_PROGRAM && env.TERM_PROGRAM !== "herdr") return { kind: "other", name: env.TERM_PROGRAM };
	return { kind: "unknown" };
}

/** Keys a terminal sends with their modifiers in xterm's sequences, with or without the protocol. */
const XTERM_SEQUENCE_KEYS = new Set(["up", "down", "left", "right", "home", "end", "pageup", "pagedown", "delete"]);

/** Keys a terminal sends as one character, which neither Ctrl nor Shift change, but for Ctrl+Space and Shift+Tab. */
const CHARACTER_KEYS = new Set(["esc", "tab", "enter", "backspace", "space"]);

/**
 * Whether a terminal passes the key on only with the Kitty keyboard protocol, since without it the terminal sends the
 * key as another, or not at all. Without it, Option comes as Esc before the key, Ctrl with a letter is a control
 * character, which Shift does not change and which is Tab for I and Enter for M, Ctrl with a digit or symbol is one
 * only for \ and ], and Cmd never comes.
 */
export function needsKittyProtocol(key: Key): boolean {
	if (key.cmd) return true;
	if (isFunctionKey(key) || XTERM_SEQUENCE_KEYS.has(key.base)) return false;
	if (CHARACTER_KEYS.has(key.base)) {
		if (key.ctrl) return key.shift || key.base !== "space";
		return key.shift && key.base !== "tab";
	}
	if (!key.ctrl) return false;
	if (key.shift) return true;
	if (/^[a-z]$/.test(key.base)) return key.base === "i" || key.base === "m";
	return key.base !== "\\" && key.base !== "]";
}

/**
 * What a terminal Castro cannot configure needs to pass the keymap's keys on: Option acting as Alt, for the keys with
 * Option, and the Kitty keyboard protocol, which Castro turns on only in the terminals it configures.
 */
export function keysNeeding(keys: readonly Key[]): { optionAsAlt: string[]; kittyProtocol: string[] } {
	return {
		optionAsAlt: keys.filter((key) => key.alt).map(keyId),
		kittyProtocol: keys.filter(needsKittyProtocol).map(keyId),
	};
}
