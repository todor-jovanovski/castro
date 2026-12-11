# Run configurations are discovered, and a small run file holds only what shared formats cannot express

Castro reads run configurations live from the files projects already have: `launchSettings.json`, npm scripts, Makefile and just targets, and `.vscode/launch.json` and `tasks.json`.
It never copies them.
A small run file per project holds only what those formats cannot express: run groups, readiness signals, dependencies, MAUI device targets and pane placement.
The agent writes it, as its notes on how to run the project's apps ([ADR-0025](0025-running-and-debugging-built-for-the-agent.md)).
Its entries refer to discovered run configurations by name, and it can define new ones where a project has none.
Runs appear in herdr panes, while debug sessions live in the editor server.

## Considered Options

- A full Castro format with existing configurations migrated into it: launch details would live in two places, and the copy would go stale whenever teammates change the shared files through their IDEs.
- Discovery alone: Rider's private multi-launch and mobile configurations, readiness signals and dependencies would have nowhere to live.

## Consequences

- The run file is private per project by default, and can be committed where the team agrees.
- `castro runs import rider` imports Rider's private run configurations once, skipping those that only mirror `launchSettings.json`.
