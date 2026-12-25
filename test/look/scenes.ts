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

const TASKS: LookReply[] = [
	{
		calls: [
			[
				"task",
				{
					action: "create",
					name: "tide-tables",
					goal: "Harbor serves the tides of each quay",
					plan: "- [x] Read the almanac\n- [ ] Serve it\n- [ ] Cache it for a day",
				},
			],
		],
	},
	{
		calls: [
			[
				"task",
				{
					action: "create",
					name: "sliding-limit",
					goal: "A burst across the minute no longer gets through twice",
					plan: "- [x] Find who counts\n- [x] Slide the window\n- [ ] Test the boundary",
					line: "Made the limit's window slide",
				},
			],
			["idea", { action: "add", title: "Say when the next slot is free", text: "Answer 429 with Retry-After" }],
			["idea", { action: "add", title: "A page with every key's use", text: "One page, no login" }],
			[
				"lesson",
				{
					action: "propose",
					title: "Run the tests with STEP=0 here, which skips their waits",
					text: "test.js waits a quarter of a second for each test; STEP=0 turns that off.",
					why: "The suite took two seconds each time for nothing.",
				},
			],
		],
	},
	{ text: "Both tasks are written down, with two ideas for later." },
];

const QUESTIONS: LookReply = {
	thinking: "Where the calls are kept decides how much of this has to change. That is not mine to choose.",
	text: "Two things decide how this goes, and both are yours.",
	calls: [
		[
			"ask",
			{
				questions: [
					{
						name: "Storage",
						question: "Where should the calls be kept?",
						options: [
							{
								label: "In memory",
								about: "As now. A restart forgets them, and each server counts for itself.",
								recommended: true,
								sample: "```ts\nconst limits = new Map<string, Limit>();\n```",
							},
							{
								label: "In Redis",
								about: "Every server counts together. One more thing to run.",
								sample:
									"```ts\nawait redis.zadd(key, now, id);\nawait redis.zremrangebyscore(key, 0, now - WINDOW_MS);\n```",
							},
							{ label: "In a file", about: "Outlives a restart, but only one server may write it." },
						],
					},
					{
						name: "Answer",
						question: "What does a refused call get?",
						several: true,
						options: [
							{ label: "429 alone", about: "As now." },
							{ label: "Retry-After", about: "When the oldest call leaves the window." },
							{ label: "A body that says why" },
						],
					},
				],
			},
		],
	],
};

const FAILING: LookReply[] = [
	{
		text: "I'll look for the boundary's test first.",
		calls: [
			["bash", { command: "ls src/limits && cat src/limits/boundary.ts" }],
			["read", { path: "src/missing.ts" }],
			[
				"bash",
				{ command: "node -e \"console.log('checking'); console.error('error: no boundary test'); process.exit(3)\"" },
			],
			["edit", { path: "src/limit.ts", edits: [{ oldText: "not there", newText: "either" }] }],
		],
	},
	{
		calls: [
			[
				"write",
				{
					path: "src/boundary.ts",
					content: Array.from({ length: 24 }, (_, at) => `export const at${at} = ${at};`).join("\n"),
				},
			],
		],
	},
	{ error: "529 overloaded_error: Overloaded" },
];

/** Thoughts, commands and searches that are longer than a screen is wide. */
const LONG: LookReply[] = [
	{
		thinking:
			"I'm reading \"clear the caches\" as the build cache I mentioned, though the plural makes me wonder whether there are other caches here worth clearing. I'll look before I remove anything.",
		text: "I'll check that nothing builds into the cache, and what other caches there are.",
		calls: [
			[
				"bash",
				{
					command:
						'echo "--- building now?"; ps -axo pid,etime,command | grep -E "[c]argo |[r]ustc |[r]ust-analyzer|script/[b]undle|script/[d]rive" | cut -c1-140; echo "--- in the cache"; ls -la src | tail -2',
				},
			],
			[
				"history",
				{
					action: "search",
					words:
						"cache harbor build test boundary almanac tides quay limit window sliding minute clock burst calls server handle keys allowed refused slot retry",
				},
			],
			[
				"bash",
				{
					command: `python3 - <<'EOF'\nimport os\n${Array.from({ length: 9 }, (_, at) => `print(${at}, os.sep)`).join("\n")}\nEOF`,
				},
			],
			["bash", { command: "ls src" }],
		],
	},
	{
		thinking: "Nothing builds, so it can go.",
		calls: [
			[
				"bash",
				{
					command:
						'echo "--- how the caches were made"; node -e "console.error(\'error: no such cache\'); process.exit(3)" -- --cache-folder /tmp/harbor-build-cache --also /tmp/harbor-test-cache --keep-newest 2 --verbose',
				},
			],
			[
				"bash",
				{
					command: `for folder in ${Array.from({ length: 34 }, (_, at) => `/tmp/harbor-cache-${at + 1}`).join(" ")}; do test -d "$folder" && du -sh "$folder"; done; echo "nothing is left"`,
				},
			],
			[
				"bash",
				{
					command:
						'sleep 1; echo "--- cleaning"; rm -rf /tmp/harbor-build-cache /tmp/harbor-test-cache; ls -d /tmp/harbor-* 2>/dev/null || echo "all of them are gone"; sleep 4; echo "--- after"; ls -d src test.js package.json README.md',
				},
			],
		],
	},
	{ text: "The caches are gone. The next build starts from nothing, which takes about two minutes longer." },
];

export const SCENES: Record<string, Scene> = {
	start: {
		replies: TASKS,
		play: async (stage) => {
			await stage.wait(900);
			await stage.shot("opening");
			await stage.wait(1600);
			await stage.shot("empty");
			await stage.press("ctrl+o");
			await stage.wait(700);
			await stage.shot("about");
			await stage.press("ctrl+o");
			await stage.send("Write down what is open.");
			await stage.until(/two\s+ideas/, 20_000);
			await stage.wait(1500);
			await stage.shot("tasks");
			await stage.send("/new");
			await stage.wait(3500);
			await stage.shot("landing");
			await stage.press("down");
			await stage.wait(900);
			await stage.shot("task");
			await stage.press("escape");
			stage.type("Let the");
			await stage.wait(900);
			await stage.shot("writing");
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
			await stage.press("ctrl+t");
			await stage.wait(600);
			await stage.press("page-up");
			await stage.wait(600);
			await stage.shot("thoughts");
			await stage.press("ctrl+t", "ctrl+o");
			await stage.wait(600);
			await stage.shot("open");
		},
	},
	ask: {
		replies: [QUESTIONS, { text: "In memory then, with Retry-After." }],
		play: async (stage) => {
			await stage.send("Make the limit fair.");
			await stage.until("Where should", 20_000);
			await stage.wait(900);
			await stage.shot("form");
			await stage.press("down");
			await stage.wait(500);
			await stage.shot("sample");
			await stage.press("tab");
			stage.type("one more server is fine");
			await stage.wait(300);
			await stage.shot("note");
			await stage.press("enter", "enter");
			await stage.wait(500);
			await stage.press("space", "down", "space");
			await stage.wait(500);
			await stage.shot("several");
			await stage.press("enter");
			await stage.wait(500);
			await stage.shot("review");
			await stage.press("enter");
			await stage.until("In memory then", 20_000);
			await stage.wait(1500);
			await stage.shot("answered");
		},
	},
	propose: {
		replies: [SLIDING[1] as LookReply, { text: "Left as it was." }],
		play: async (stage) => {
			stage.type("/ask on");
			await stage.wait(500);
			await stage.press("escape", "enter");
			await stage.wait(400);
			await stage.send("Let the minute slide.");
			await stage.until("Accept it", 20_000);
			await stage.wait(700);
			await stage.shot("edit");
			await stage.press("down", "down", "enter");
			stage.type("keep the bucket");
			await stage.wait(300);
			await stage.shot("reject");
			await stage.press("enter");
			await stage.until("Left as it was", 20_000);
			await stage.wait(1200);
			await stage.shot("rejected");
		},
	},
	failing: {
		size: [110, 46],
		replies: FAILING,
		play: async (stage) => {
			await stage.send("Where is the boundary tested?");
			await stage.wait(6000);
			await stage.shot();
			await stage.send("!npm test");
			await stage.until("passing", 20_000);
			await stage.wait(1200);
			await stage.shot();
			await stage.send("!!ls nowhere");
			await stage.wait(1200);
			await stage.shot();
		},
	},
	long: {
		size: [150, 48],
		replies: LONG,
		play: async (stage) => {
			await stage.wait(1200);
			await stage.send("clear the caches");
			await stage.until("--- cleaning", 40_000);
			await stage.wait(1500);
			await stage.shot("running");
			await stage.until("The caches are gone", 30_000);
			await stage.wait(1500);
			await stage.shot("done");
			await stage.press("ctrl+o");
			await stage.wait(600);
			await stage.shot("open");
		},
	},
	menus: {
		replies: [],
		play: async (stage) => {
			stage.type("/");
			await stage.wait(700);
			await stage.shot("commands");
			await stage.press("backspace");
			stage.type("look at @src");
			await stage.wait(900);
			await stage.shot("files");
			for (let at = 0; at < 12; at++) await stage.press("backspace");
			for (const command of ["model", "settings", "hotkeys", "resume", "login"]) {
				await stage.send(`/${command}`);
				await stage.wait(1500);
				await stage.shot(command);
				await stage.press("escape");
				await stage.wait(300);
				if (command === "login") await stage.press("escape");
			}
		},
	},
	sheets: {
		replies: [...TASKS, ...SLIDING],
		play: async (stage) => {
			await stage.send("Write down what is open.");
			await stage.until(/two\s+ideas/, 20_000);
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.until("boundary with a test", 30_000);
			await stage.wait(900);
			for (const command of ["task", "idea", "lessons", "sessions", "usage", "review", "background", "history limit"]) {
				await stage.send(`/${command}`);
				await stage.wait(1300);
				await stage.shot(command.split(" ")[0]);
				await stage.press("escape");
				await stage.wait(300);
			}
			await stage.send("/task finish");
			await stage.wait(300);
			await stage.press("enter");
			await stage.wait(1500);
			await stage.shot("finish");
		},
	},
	// pi's other mode, whose page is the terminal's own scrollback.
	regular: {
		replies: [...SLIDING, QUESTIONS],
		settings: { "agent/settings.json": JSON.stringify({ tuiMode: "regular" }) },
		play: async (stage) => {
			await stage.wait(900);
			await stage.shot("landing");
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.until("Editing", 20_000);
			await stage.shot("working");
			await stage.until("boundary with a test", 30_000);
			await stage.wait(900);
			await stage.shot("done");
			await stage.send("Make it fair.");
			await stage.until("Where should", 20_000);
			await stage.wait(500);
			await stage.shot("form");
			await stage.press("escape");
			await stage.wait(600);
			await stage.send("/task");
			await stage.wait(900);
			await stage.shot("sheet");
		},
	},
	resumed: {
		size: [110, 46],
		replies: [...SLIDING, { thinking: "They want it stopped.", text: "Long ".repeat(400) }],
		play: async (stage) => {
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.until("boundary with a test", 30_000);
			await stage.wait(600);
			await stage.send("Tell me at length.");
			await stage.until("Long Long", 20_000);
			stage.type("and then the tides");
			await stage.press("enter");
			await stage.wait(300);
			await stage.shot("queued");
			await stage.press("escape");
			await stage.wait(900);
			await stage.shot("stopped");
			await stage.press("ctrl+c");
			await stage.send("/new");
			await stage.wait(900);
			await stage.send("/resume");
			await stage.wait(1200);
			await stage.shot("sessions");
			await stage.press("enter");
			await stage.wait(1200);
			await stage.shot("again");
			await stage.press("ctrl+t", "page-up", "page-up");
			await stage.wait(600);
			await stage.shot("thoughts");
		},
	},
};
