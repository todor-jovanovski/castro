# Neovim is the editor, run as one server per workspace

Partly superseded by [ADR-0027](0027-castro-is-the-harness-and-environments-plug-in.md): from Phase 5, the workspace server holds the language servers and debug sessions the agent and your editor share, and Tern's editor can be your editor instead of Neovim; the editor server keeps your open files and their unsaved changes while Neovim is your editor.

Castro's editor is Neovim, run headless as one editor server per workspace (`nvim --headless --listen`).
Editors attach to it with `nvim --remote-ui`, and the agent reaches the same server through Neovim's RPC API.
The agent therefore uses the editor's language servers and live debug session instead of starting its own, and closing an editor loses nothing.

## Considered Options

- TTT: non-modal and closest to Rider, but its plugins cannot query its language servers, so an agent needs a second language server, and its debugger is not merged yet.
- Fresh: non-modal, but GPL-3, pre-1.0, no debugger, and its own workspace and agent orchestration duplicates herdr.
- hed (v2.0.2, evaluated in November 2026): a small C editor whose features are plugins compiled into it, with a modeless VSCode keymap beside its Vim one.
  - It is one process tied to one terminal, with no headless mode, no attachable UI and, for the agent, only an MCP socket that reads and replaces lines in the current buffer and runs commands without returning their results.
  - Its input blocks while an operator waits for its next key and while fzf, lazygit, yazi or rg run, so nothing else in the editor runs meanwhile.
    An editor server therefore means reworking its core, which puts Castro on another project's roadmap or on a fork, as ADR-0001 and ADR-0004 rejected.
  - It has one language server per language without settings, csharp-ls rather than Roslyn, no debug adapter client, no diff view and no Kitty keyboard protocol, so Castro would maintain every language and tool in C on its own.
  - It did not build on macOS without three fixes, saved CRLF files as LF, opened one file as two buffers under two spellings of its path, ignored changes made on disk, and redrew after a resize only on the next key.
  - Measured against Neovim 0.12.4: lighter on ordinary files (8 MB against about 20 MB), equally fast below anything noticeable, but on a 1.1-million-line file with tree-sitter it took 4.3 s to open, 888 MB and about 76 ms per typed key, against 0.14 s, 412 MB and about 1 ms.
  - Worth reconsidering if it gains a headless server mode with an API that returns language-server results, and a debug adapter client.

## Consequences

- Text editing is modal.
  This is the one cost of the decision, accepted because the shared editor server is the foundation of the agent-editor bridge.
- Castro owns a Neovim configuration and must pin plugin versions to keep it stable.
