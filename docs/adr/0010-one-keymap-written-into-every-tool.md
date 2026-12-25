# One keymap is written into every tool

Superseded by [ADR-0030](0030-castro-is-the-harness-alone.md).

Castro's keymap has global, editor and agent sections, kept as the starter keymap each version ships with and one keymap file of your changes over it, and `castro keys` writes the WezTerm, herdr, Neovim and pi keybinding configurations from it.
It refuses a key that is already taken in another layer, so clashes are found when the keymap is written, not when a key silently does the wrong thing.
The starter keymap uses Rider's shortcuts for IDE actions, on Ctrl+Option chords ([ADR-0019](0019-ctrl-option-chords-rather-than-cmd.md)), working in every Neovim mode, while text editing stays Vim.
It uses no function keys, since they are not on every keyboard; the actions Rider puts on them get one chord each, rather than leader-key sequences (several keys per step, normal mode only) or a stepping mode (which takes over Vim keys while the debugger is paused).

## Considered Options

- Each tool keeping its own keys: four keymaps to learn, and the clashes between them stay.
- Unifying only the shortcuts that work in any pane: the editor and agent keymaps would still clash with the layers around them.
- The whole keymap copied into your file once: keys for the actions later versions add would never reach it unless Castro edited a file you maintain on every update.

## Consequences

- The generated configurations are outputs: editing them by hand is lost on the next `castro keys`.
- Configuration files you own, WezTerm's and herdr's, are changed in one marked place each, and the rest of them stays yours.
- Many of the keymap's chords need the Kitty keyboard protocol in the terminal, and the terminal's own default must be removed for each key the keymap uses that the terminal takes, so each terminal Castro supports needs a writer of its own, WezTerm's first.
- Cmd+click and Rider's Shift Shift cannot work in a terminal; Ctrl+click and a regular shortcut replace them.
