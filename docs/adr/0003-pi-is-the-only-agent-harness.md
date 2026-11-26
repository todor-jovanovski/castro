# pi is Castro's only agent harness

Castro's agent features are built for pi alone: one integration, used for every task and every provider.

## Considered Options

- omp: its main additions are language-server and debugger tools that start their own servers, which the editor server already provides, and it is a fork that releases daily and stopped syncing with pi in March 2026.
- pi as the main harness with Claude Code also integrated: it would keep Claude subscriptions on the path Anthropic sanctions, but it means two integrations to maintain, and the Claude Code one would always be shallower.
- Claude Code alone: Claude-only and closed, so no switching providers and little control over compaction and context.

## Consequences

- Claude Code is not integrated.
  Using a Claude subscription from pi carries account risk under Anthropic's terms; how Castro handles subscriptions is decided separately.
- Castro is designed for pi alone.
  If another harness is ever added, the parts it needs to share are extracted then, not in advance.
