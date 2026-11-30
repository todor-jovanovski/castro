// The terminal is one writer among several (the spec's "Keybindings"): WezTerm's comes first, and each other terminal
// gets its own once its Cmd and Option chords are proven to reach herdr, Neovim and pi. In a terminal Castro cannot
// configure yet, castro keys and castro doctor say so, and which keys will not arrive.
import { type Key, keyId } from "./keys.ts";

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

/**
 * The keys a terminal Castro cannot configure will not pass on: Cmd chords, which such a terminal keeps for its own
 * menus or sends without the Kitty keyboard protocol, which Castro turns on only in the terminals it configures.
 */
export function keysNotArriving(keys: readonly Key[]): string[] {
	return keys.filter((key) => key.cmd).map(keyId);
}
