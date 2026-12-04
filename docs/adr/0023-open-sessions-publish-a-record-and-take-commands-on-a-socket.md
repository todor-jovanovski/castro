# Open sessions publish a record and take commands on a socket of their own

Every agent running in pi's interactive mode, in herdr or any other terminal, publishes a record of its open session in `~/.castro/open-sessions/<pid>.json`: its state (working, waiting for you, idle, failed), one line of detail, its workspace, herdr pane, title, model and context use.
It writes the record whole on each change, gathering a burst of events into one write, and removes it as it quits or exits; a record its agent left behind, as when it was killed, goes once a reader finds the process gone, telling a reused pid apart by when the agent started.
Each agent also listens on a socket of its own beside the record, which takes one JSON line per command and answers with one: stop its run, send it a message, or answer its record.
The orchestrator reads the records, watching their folder, and sends the commands, so it oversees every open session without a process of its own between it and the agents, as ADR-0011 has it.

## Considered Options

- herdr as the source: herdr knows each agent's pane and state, but only inside herdr, only the three states it reports, and nothing of the session's title, model or context, and stopping or messaging an agent through it means typing keys into its pane.
- Records alone, with commands as files the agent watches: a command waits on the watcher and says nothing back, so the orchestrator cannot tell a stop that worked from an agent that is gone or frozen.
- One connection per agent that the orchestrator keeps open, with the agent pushing its record over it: no file to read, but nothing outside a connected orchestrator sees the sessions, such as `castro sessions --list`, a test or a later tool, and every reader needs its own connections.
- A service holding every session's state: ADR-0011 rules out a background service, and agents would depend on it to start.

## Consequences

- The orchestrator works in herdr and outside it, and any other Castro process can list the open sessions by reading one folder.
- A command answers what happened, or that the session is not answering or no longer open, within a few seconds.
- The socket's folder is yours alone, as an editor server's is, and a long home folder puts the socket under `/tmp/castro-<uid>`, so only you can reach an agent.
- The records are a public interface between versions: an orchestrator of one version reads the records of agents another version runs, so fields are only added, never renamed or removed.
