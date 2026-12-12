// The starter keymap: the keymap this version of Castro ships with (CONTEXT.md), as docs/phase-1-plan.md's "Starter
// keymap" lays it out: Rider's macOS letters on Ctrl+Option chords rather than Cmd (ADR-0019), with Rider's Windows and
// Linux keys where two of its macOS shortcuts would become one chord, or a chord a terminal sends as another key. Your
// keymap file holds only your changes to it, so keys for actions a later version adds reach you without touching it.
// The agent keeps pi's own shortcuts (pi-actions.ts), beside Castro's own in its agent section.

export type Section = "global" | "editor" | "agent";

export const SECTIONS: readonly Section[] = ["global", "editor", "agent"];

export interface Action {
	/** Its stable name in its section, which your keymap file and the tools' configurations use. */
	name: string;
	description: string;
	/** The starter keymap's keys for it, as the keymap writes keys. */
	keys: readonly string[];
	/** Whether its keys take keys Neovim uses, on purpose, as a Rider shortcut that clashes with Vim does. */
	overVim?: boolean;
}

export const STARTER_KEYMAP: Readonly<Record<Section, readonly Action[]>> = {
	// Shortcuts that work in any pane, as herdr bindings that call the herdr plugin's action of the same name.
	global: [
		{
			name: "switch-editor-agent",
			description: "Switch between this workspace's editor and agent, opening either if it is missing",
			// A for agent: WezTerm on macOS loses Esc with Ctrl and Option, as with Cmd.
			keys: ["ctrl+alt+a"],
		},
		{
			name: "open-editor-beside",
			description: "Bring the editor beside this pane, or send it back to its tab",
			keys: ["ctrl+alt+shift+e"],
		},
		{ name: "go-to-file", description: "Go to file", keys: ["ctrl+alt+shift+o"] },
		{ name: "search-everywhere", description: "Search everywhere: files, symbols and actions", keys: ["ctrl+alt+t"] },
		{ name: "find-in-files", description: "Find in files", keys: ["ctrl+alt+shift+f"] },
		// S for sessions: the orchestrator, in a herdr popup.
		{
			name: "sessions",
			description: "Every open session: go to one, stop it or send it a message",
			keys: ["ctrl+alt+s"],
		},
		// M for model, as pi's /model: the agent's model picker, which lists the models under each listed account.
		{
			name: "switch-account",
			description: "Switch account: the agent's model picker, with the models under each account this folder lists",
			keys: ["ctrl+alt+shift+m"],
		},
		// 4 as Rider's Run window, Cmd+4: the workspace's runs tab.
		{ name: "runs", description: "Go to this workspace's runs", keys: ["ctrl+alt+4"] },
		// R as Rider's Rerun, Cmd+R.
		{
			name: "restart-run",
			description: "Restart the run in this pane, or the workspace's last started run",
			keys: ["ctrl+alt+r"],
		},
		// 0 as Rider's Commit window, Cmd+0: the agent's review picker.
		{
			name: "review",
			description: "Review the agent's work: its last turn, its session, its task or an earlier turn, in the editor",
			keys: ["ctrl+alt+0"],
		},
	],
	// IDE actions in Neovim, in every mode (nvim/lua/castro/actions.lua).
	editor: [
		{ name: "go-to-declaration", description: "Go to declaration", keys: ["ctrl+alt+b"] },
		{ name: "find-usages", description: "Find usages", keys: ["ctrl+alt+u"] },
		// Rider's Ctrl+Alt+Shift+N, since its macOS Cmd+Option+O would be go to type's chord.
		{ name: "go-to-symbol", description: "Go to symbol", keys: ["ctrl+alt+shift+n"] },
		{ name: "go-to-type", description: "Go to type", keys: ["ctrl+alt+o"] },
		{ name: "recent-files", description: "Recent files", keys: ["ctrl+alt+e"] },
		{ name: "file-structure", description: "File structure", keys: ["ctrl+alt+7"] },
		// Rider's Ctrl+Alt+Left and Right, since a terminal without the Kitty keyboard protocol sends Ctrl+Option+[ as two
		// Escs, and Neovim takes them for one another, as nvim/lua/castro/keymap.lua says.
		{ name: "back", description: "Back", keys: ["ctrl+alt+left"] },
		{ name: "forward", description: "Forward", keys: ["ctrl+alt+right"] },
		{ name: "next-error", description: "Next error, or warning in a file without errors", keys: ["ctrl+alt+j"] },
		{
			name: "previous-error",
			description: "Previous error, or warning in a file without errors",
			keys: ["ctrl+alt+shift+j"],
		},
		{ name: "error-description", description: "Error description", keys: ["ctrl+alt+i"] },
		{ name: "quick-documentation", description: "Quick documentation", keys: ["ctrl+alt+d"] },
		{ name: "parameter-info", description: "Parameter info", keys: ["ctrl+alt+p"] },
		{ name: "context-actions", description: "Context actions and quick fixes", keys: ["alt+enter"] },
		{ name: "reformat", description: "Reformat the file, or the selection", keys: ["ctrl+alt+l"] },
		{ name: "comment", description: "Comment or uncomment the line, or the selection", keys: ["ctrl+alt+/"] },
		// Rider's Ctrl+G, since its macOS Cmd+L would be reformat's chord.
		{ name: "go-to-line", description: "Go to line", keys: ["ctrl+alt+g"] },
		{ name: "find-action", description: "Find action", keys: ["ctrl+alt+shift+a"] },
		{ name: "close-tab", description: "Close the file, keeping its window", keys: ["ctrl+alt+w"] },
		// Vim's Ctrl+Tab goes to the last tab page, and Castro's editor shows no tab pages.
		{ name: "switcher", description: "Switcher: open files", keys: ["ctrl+tab"], overVim: true },
		{ name: "file-explorer", description: "File explorer", keys: ["ctrl+alt+1"] },
		{ name: "problems", description: "Problems", keys: ["ctrl+alt+6"] },
		{ name: "git", description: "Git changes", keys: ["ctrl+alt+9"] },
		// Rider's Rollback, Cmd+Option+Z: in review, the change under the cursor goes back to the checkpoint.
		{
			name: "revert-change",
			description: "Revert the change under the cursor: in review to its checkpoint, elsewhere to git's index",
			keys: ["ctrl+alt+z"],
		},
		// Y for yes, as the proposed edit's dialog in the agent takes y, and with Shift the other answer, as with errors.
		{
			name: "accept-edit",
			description: "Accept the agent's proposed edit open in the editor, as you left it",
			keys: ["ctrl+alt+y"],
		},
		{
			name: "reject-edit",
			description: "Reject the agent's proposed edit open in the editor, saying what it should do instead",
			keys: ["ctrl+alt+shift+y"],
		},
		{ name: "switch-solution", description: "Switch C# solution", keys: ["ctrl+alt+shift+s"] },
		// K as Claude Code's IDE plugins share a selection, with Cmd+Option+K.
		{
			name: "send-to-agent",
			description: "Send the selection, or the errors under the cursor, to the agent",
			keys: ["ctrl+alt+k"],
		},
		// The debugger's: Rider puts most on function keys, which the keymap leaves alone. 8 as Rider's Toggle Line
		// Breakpoint, Cmd+F8, and 2 as its Stop, Cmd+F2; Shift+R as its Resume, Cmd+Option+R, since Ctrl+Option+R restarts
		// a run; N for next, as debuggers name stepping over; I for into, Shift since Ctrl+Option+I is error description;
		// U for up, out to the caller; 5 as Rider's Debug window, Cmd+5.
		{ name: "toggle-breakpoint", description: "Toggle a breakpoint on this line", keys: ["ctrl+alt+8"] },
		{ name: "resume", description: "Resume the stopped app, or start debugging", keys: ["ctrl+alt+shift+r"] },
		{ name: "step-over", description: "Step over", keys: ["ctrl+alt+n"] },
		{ name: "step-into", description: "Step into", keys: ["ctrl+alt+shift+i"] },
		{ name: "step-out", description: "Step out", keys: ["ctrl+alt+shift+u"] },
		{
			name: "stop-debugging",
			description: "Stop debugging: detach from attached apps, and end the apps the debugger started",
			keys: ["ctrl+alt+2"],
		},
		{ name: "debug-view", description: "Show or hide the debug view", keys: ["ctrl+alt+5"] },
	],
	// Castro's own actions in the agent, as pi shortcuts (src/agent/agent-keys.ts).
	agent: [
		{
			name: "toggle-unfocused",
			description: "Toggle unfocused, which leaves the location line out of your messages",
			keys: ["ctrl+alt+shift+u"],
		},
		// P for proposed edits: while it is on, each edit of the agent's waits for your answer.
		{
			name: "toggle-ask",
			description: "Toggle ask before editing, which has each edit of the agent's wait for you to accept it",
			keys: ["ctrl+alt+shift+p"],
		},
		// B for background; Claude Code's Ctrl+B is herdr's prefix.
		{
			name: "move-to-background",
			description: "Move the command the agent runs to the background, where it runs on while the agent goes on",
			keys: ["ctrl+alt+b"],
		},
	],
};
