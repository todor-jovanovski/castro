# Each agent keeps one connection to its workspace's editor server

Superseded by [ADR-0030](0030-castro-is-the-harness-alone.md).

Each agent uses the editor server of the workspace its session's folder is in, as `castro editor` run in that folder would, so its tools answer for the checkout it works in.
It keeps one msgpack-RPC connection to that editor server whenever it runs, connecting when one starts and never starting one for that alone, and registers there with its herdr pane.
Everything between the agent and the editor goes over that connection: the editor server pushes your location to the agent as it changes, delivers what you send from the editor to the agent you choose, and answers the agent's editor tools, which start the editor server when there is none.

## Considered Options

- Asking when needed: the agent asks the editor server for your location as you send each message, with a timeout, so every send waits a round trip and a busy editor server, as one holding a pending operator such as `d`, leaves the message without its location.
  Sending from the editor then needs a way into a running agent of its own, such as a socket each agent serves and records under `~/.castro/agents`, so the two directions take two mechanisms.
- herdr as the way in, typing what the editor sends into the agent's pane: it works only inside herdr, and pi takes a typed newline for sending the message.

## Consequences

- Sending a message never waits on the editor, and the status line shows the location the next message carries.
- An agent watches for its workspace's editor server to start, and connects again whenever its connection closes.
- A connection alone never keeps an editor server from its idle stop: only tool requests count as an agent's use, as ADR-0011 has it.
- Nothing but the editor server reaches a running agent's editor features, so the agent's own state, such as unfocused, is toggled from the agent, by a key of the keymap's agent section; the orchestrator reaches the agent too, but only to stop its run or send it a message, on a socket of the agent's own (ADR-0023).
