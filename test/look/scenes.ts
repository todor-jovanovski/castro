// The scenes of Castro's terminal UI that pictures are taken of (look.ts).
import type { LookReply, Scene } from "./stage.ts";

const THINKING = `The user wants the limit to slide instead of resetting on the minute. Right now \`allows\` buckets calls by clock minute, so 120 calls at 11:59:59 and 120 more at 12:00:01 both pass.

A sliding window needs the time of each call. We already keep \`seen\`, so the change is small: keep the calls of the last 60 seconds and count those.

**Checking who calls it**

\`handle\` in server.ts passes \`now\`, so tests can move the clock. Nothing else reads \`seen\`, which means its meaning can change without breaking anyone.

I should look at the file first, then edit, then run the tests.`;

const SLIDING: LookReply[] = [
	{
		thinking: THINKING,
		text: "The limit counts calls by the clock's minute, so a burst across the boundary gets through twice. I'll read the code and make the window slide.",
		calls: [
			["read", { path: "src/limit.ts" }],
			["read", { path: "src/server.ts" }],
			["bash", { command: "rg -n 'allows|seen' src" }],
		],
	},
	{
		thinking: "Only `limit.ts` needs to change. Filter by age rather than by bucket.",
		calls: [
			[
				"edit",
				{
					path: "src/limit.ts",
					edits: [
						{
							oldText:
								"	const minute = Math.floor(now / 60_000);\n	limit.seen = limit.seen.filter((call) => Math.floor(call / 60_000) === minute);",
							newText: "	limit.seen = limit.seen.filter((call) => now - call < WINDOW_MS);",
						},
						{
							oldText: "/** Whether a key may call now. */",
							newText:
								"/** How long a call counts against the limit. */\nconst WINDOW_MS = 60_000;\n\n/** Whether a key may call now. */",
						},
					],
				},
			],
			["bash", { command: "npm test" }],
		],
	},
	{
		text: `The limit now slides: a call counts for 60 seconds from when it was made, whatever the clock says.

- **\`src/limit.ts\`** keeps the calls of the last minute and drops older ones as it checks.
- \`handle\` in \`src/server.ts:5\` needed no change, since it already passes \`now\`.

| Case | Before | After |
| --- | --- | --- |
| 120 calls, then 1 | refused | refused |
| 120 at 11:59:59, 1 at 12:00:01 | **allowed** | refused |

\`\`\`ts
limit.seen = limit.seen.filter((call) => now - call < WINDOW_MS);
\`\`\`

All 4 tests pass. Want me to cover the boundary with a test of its own?`,
	},
];

export const SCENES: Record<string, Scene> = {
	start: {
		replies: [],
		play: async (stage) => {
			await stage.wait(1500);
			await stage.shot();
		},
	},
	turn: {
		size: [110, 46],
		replies: SLIDING,
		play: async (stage) => {
			await stage.wait(1200);
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.wait(1200);
			await stage.shot("thinking");
			await stage.until("passing", 30_000);
			await stage.shot("tools");
			await stage.until("boundary with a test", 30_000);
			await stage.wait(1200);
			await stage.shot("done");
		},
	},
};
