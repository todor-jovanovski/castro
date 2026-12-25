// Castro's own shortcuts in the agent: Ctrl+Option chords, which no key of pi's own takes and Casterm passes on. pi's
// keybindings.json, in Castro's agent folder, changes pi's own keys.
import type { KeyId } from "@earendil-works/pi-tui";

/** U for unfocused. */
export const TOGGLE_UNFOCUSED: KeyId = "ctrl+shift+alt+u";
/** P for proposed edits: while it is on, each edit of the agent's waits for your answer. */
export const TOGGLE_ASK: KeyId = "ctrl+shift+alt+p";
/** B for background. */
export const MOVE_TO_BACKGROUND: KeyId = "ctrl+alt+b";
