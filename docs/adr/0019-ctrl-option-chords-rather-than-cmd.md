# The keymap's shortcuts are Ctrl+Option chords, not Cmd

Superseded by [ADR-0030](0030-castro-is-the-harness-alone.md).

The starter keymap puts its global and editor shortcuts on Ctrl+Option chords, `ctrl+alt` in the keymap's notation, rather than on Cmd.
It keeps the letters of Rider's macOS shortcuts with Ctrl+Option in place of Cmd, so Cmd+B becomes Ctrl+Option+B and Cmd+Shift+O becomes Ctrl+Option+Shift+O.
Where that would make two of Rider's shortcuts one chord, or give a chord that a terminal sends as another key, it takes Rider's Windows and Linux key, which is Ctrl-based already: reformat keeps Ctrl+Option+L and go to line takes Ctrl+Option+G, go to symbol takes Ctrl+Option+Shift+N beside go to type's Ctrl+Option+O, and back and forward take Ctrl+Option+Left and Right, since a terminal without the Kitty keyboard protocol sends Ctrl+Option+[ as two Escs.
Ctrl+Option is nearly free in every layer: macOS takes only Ctrl+Option+Space, WezTerm's defaults use it only with Shift (' and 5 split panes, the arrows resize them), pi only for Ctrl+Option+], and Vim, Castro's Neovim plugins and herdr not at all.

## Considered Options

- Cmd chords, which Phase 0 proved reach every layer and milestone 6 first built: Cmd is the one modifier no program in a pane uses, but it clashes at the edges, with macOS and with WezTerm's own Cmd+W, Cmd+T and Cmd+1 to 9, which the keymap had to take from WezTerm in every pane (milestone 6's check lost Cmd+W outside the editor), and it reaches a pane only through the Kitty keyboard protocol, so no key works in a terminal before Castro has a writer for it.
- Plain Ctrl chords, as in Rider's Windows keymap: Ctrl is taken almost everywhere inside panes, by Vim, readline, pi and herdr's Ctrl+B prefix.
- Both a Cmd and a Ctrl+Option starter keymap, chosen when setting up the keys: twice the keymap to keep free of clashes, and set aside, since Ctrl+Option chords serve in daily use.

## Consequences

- WezTerm keeps its Cmd keys, so Cmd+W closes its tab or window again, and Castro's WezTerm file removes WezTerm's own key only for the few of the keymap's keys that are WezTerm defaults, Ctrl+Tab and Option+Enter, and for pi's own keys, such as Ctrl+Shift+F.
- Ctrl+Option with a letter reaches a pane from any terminal that passes Option on as Alt, with or without the Kitty keyboard protocol; with a digit, a symbol, Shift, Esc, or I or M, whose control characters are Tab and Enter, it needs the protocol, which Castro's WezTerm file still turns on.
- WezTerm on macOS loses Esc with Cmd or Ctrl, but for Ctrl+Esc alone, so the keymap uses no Esc chord: switching between the editor and the agent is Ctrl+Option+A, not Claude Code's Cmd+Esc.
- Neovim maps a Ctrl chord also by the control character it makes, so Castro's Neovim takes that second mapping back where the character is a key of its own, Esc, Tab or Enter: Ctrl+Option+I does not take Option+Tab.
- The modifier matches neither the Mac's habits nor Rider's macOS keymap, and is a two-key chord in the keyboard's corner.
- VoiceOver uses Ctrl+Option as its own modifier, so while VoiceOver runs, its keys come first.
