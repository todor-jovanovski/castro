# Run configurations are discovered, and a small run file holds only what shared formats cannot express

Superseded by [ADR-0030](0030-castro-is-the-harness-alone.md).

Castro reads run configurations live from the files projects already have: `launchSettings.json`, npm scripts, Makefile and just targets, `.vscode/launch.json` and `tasks.json`, and docker compose services.
It never copies them.
A small run file per project holds only what those formats cannot express: run groups, readiness signals, dependencies and MAUI device targets.
The agent writes it, as its notes on how to run the project's apps ([ADR-0025](0025-running-and-debugging-built-for-the-agent.md)).
Its entries refer to discovered run configurations by name, and it can define new ones where a project has none.
Runs appear in herdr panes, while debug sessions live in the editor server.

## Considered Options

- A full Castro format with existing configurations migrated into it: launch details would live in two places, and the copy would go stale whenever teammates change the shared files through their IDEs.
- Discovery alone: Rider's private multi-launch and mobile configurations, readiness signals and dependencies would have nowhere to live.

## Consequences

- The run file is private per project by default, and can be committed where the team agrees.
- Rider's private run configurations are not imported: the agent reads them when it works out how to run a project, and writes what it needs into the run file.
