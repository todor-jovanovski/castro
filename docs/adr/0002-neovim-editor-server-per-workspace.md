# Neovim is the editor, run as one server per workspace

Castro's editor is Neovim, run headless as one editor server per workspace (`nvim --headless --listen`).
Editors attach to it with `nvim --remote-ui`, and the agent reaches the same server through Neovim's RPC API.
The agent therefore uses the editor's language servers and live debug session instead of starting its own, and closing an editor loses nothing.

## Considered Options

- TTT: non-modal and closest to Rider, but its plugins cannot query its language servers, so an agent needs a second language server, and its debugger is not merged yet.
- Fresh: non-modal, but GPL-3, pre-1.0, no debugger, and its own workspace and agent orchestration duplicates herdr.

## Consequences

- Text editing is modal.
  This is the one cost of the decision, accepted because the shared editor server is the foundation of the agent-editor bridge.
- Castro owns a Neovim configuration and must pin plugin versions to keep it stable.
