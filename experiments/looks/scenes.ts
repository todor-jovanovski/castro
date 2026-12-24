// What happens in the session of the looks: the first message has a limit slide, with two questions on the way, the
// second ships it, with a build that fails, an edit you are asked about and a version to pick, and any other is told
// that this was all. A task you carry on with says where it stands.
import type { Answer, Question } from "./form.ts";
import type { Diff, Scene } from "./session.ts";

export const FIRST_PROMPT = "The limit counts calls by the clock. Let the minute slide.";
export const SECOND_PROMPT = "Good. Build it and ship it.";

const FIRST_THOUGHT = `The user wants the limit to slide instead of resetting on the minute. Right now \`allows\` buckets calls by clock minute, so 120 calls at 11:59:59 and 120 more at 12:00:01 both pass.

**Finding who reads the calls**
\`handle\` in server.ts passes \`now\`, so tests can move the clock. Nothing else reads \`seen\`, which means its meaning can change without breaking anyone.

**Where the calls should live**
A sliding window needs the time of every call. In memory that is simple, but a restart forgets the last minute, and with two servers each would count alone. That is a trade-off the user should decide, not me.`;

const STORAGE: Question = {
	name: "Storage",
	asks: "Where should the times of the calls live?",
	options: [
		{
			label: "In memory",
			about: "Fastest, and nothing to run. A restart forgets the last minute.",
			recommended: true,
			sample: ["const seen = new Map<string, number[]>();", "seen.get(key)?.push(now);"],
		},
		{
			label: "SQLite",
			about: "Survives restarts in one file. About 40 µs a call.",
			sample: ['const add = db.prepare("insert into calls values (?, ?)");', "add.run(key, now);"],
		},
		{
			label: "Redis",
			about: "Shared by every server, but one more thing to run.",
			sample: ["await redis.zAdd(key, { score: now, value: id });", "await redis.expire(key, 60);"],
		},
	],
};

const WITH_IT: Question = {
	name: "With it",
	asks: "What else should change with it?",
	several: true,
	options: [
		{ label: "Tests at the boundary", about: "One at 11:59:59 and one two seconds later.", recommended: true },
		{ label: "A Retry-After header", about: "Tells a refused caller when to come back." },
		{ label: "A line in the README", about: "Says that the minute slides now." },
	],
};

const LIMIT = `export interface Limit {
	calls: number;
	seen: number[];
}

/** Whether a key may call now. */
export function allows(limit: Limit, now: number): boolean {
	const minute = Math.floor(now / 60_000);
	limit.seen = limit.seen.filter((call) => Math.floor(call / 60_000) === minute);
	if (limit.seen.length >= limit.calls) return false;
	limit.seen.push(now);
	return true;
}`.split("\n");

const SERVER = `import { allows, type Limit } from "./limit.ts";

const limits = new Map<string, Limit>();

export function handle(key: string, now = Date.now()): number {
	const limit = limits.get(key) ?? { calls: 120, seen: [] };
	limits.set(key, limit);
	return allows(limit, now) ? 200 : 429;
}`.split("\n");

const MATCHES = [
	"src/limit.ts:3:	seen: number[];",
	"src/limit.ts:7:export function allows(limit: Limit, now: number): boolean {",
	"src/limit.ts:9:	limit.seen = limit.seen.filter(…",
	"src/limit.ts:10:	if (limit.seen.length >= limit.calls) return false;",
	"src/limit.ts:11:	limit.seen.push(now);",
	'src/server.ts:1:import { allows, type Limit } from "./limit.ts";',
	"src/server.ts:6:	const limit = limits.get(key) ?? { calls: 120, seen: [] };",
	"src/server.ts:8:	return allows(limit, now) ? 200 : 429;",
];

const SLIDE: Diff[] = [
	{ kind: " ", number: 4, text: "}" },
	{ kind: " ", number: 5, text: "" },
	{ kind: "+", number: 6, text: "/** How long a call counts against the limit. */" },
	{ kind: "+", number: 7, text: "const WINDOW_MS = 60_000;" },
	{ kind: "+", number: 8, text: "" },
	{ kind: " ", number: 9, text: "/** Whether a key may call now. */" },
	{ kind: " ", number: 10, text: "export function allows(limit: Limit, now: number): boolean {" },
	{ kind: "-", number: 8, text: "	const minute = Math.floor(now / 60_000);" },
	{ kind: "-", number: 9, text: "	limit.seen = limit.seen.filter((call) => Math.floor(call / 60_000) === minute);" },
	{ kind: "+", number: 11, text: "	limit.seen = limit.seen.filter((call) => now - call < WINDOW_MS);" },
	{ kind: " ", number: 12, text: "	if (limit.seen.length >= limit.calls) return false;" },
];

const TEST = `import { expect, test } from "vitest";
import { allows } from "../src/limit.ts";

test("slides with the minute", () => {
	const limit = { calls: 1, seen: [] };
	const late = Date.UTC(2026, 0, 1, 11, 59, 59);
	expect(allows(limit, late)).toBe(true);
	expect(allows(limit, late + 2_000)).toBe(false);
	expect(allows(limit, late + 60_000)).toBe(true);
});`.split("\n");

const HEADER: Diff[] = [
	{ kind: " ", number: 7, text: "	limits.set(key, limit);" },
	{ kind: "-", number: 8, text: "	return allows(limit, now) ? 200 : 429;" },
	{ kind: "+", number: 8, text: "	if (allows(limit, now)) return { status: 200 };" },
	{ kind: "+", number: 9, text: "	return { status: 429, retryAfter: limit.seen[0] + WINDOW_MS - now };" },
	{ kind: " ", number: 10, text: "}" },
];

const README: Diff[] = [
	{ kind: " ", number: 3, text: "Serves the keys of a small harbor." },
	{ kind: "+", number: 4, text: "Each key may call 120 times in any 60 seconds." },
];

const has = (answer: Answer | undefined, label: string) => answer?.picked.includes(label) === true;

export const sliding: Scene = async (agent) => {
	agent.plan("sliding-limit", [
		"Find who reads the calls",
		"Let the window slide",
		"Cover the boundary",
		"Run the tests",
	]);
	await agent.wait(500);
	await agent.think(FIRST_THOUGHT, 9000);
	await agent.say(
		"The limit counts by the clock's minute, so a burst across the boundary gets through twice. Let me see who uses it.",
	);
	await agent.steps(
		{ tool: "read", target: "src/limit.ts", ms: 700, figure: "14 lines", content: LIMIT },
		{ tool: "read", target: "src/server.ts", ms: 1000, figure: "9 lines", content: SERVER },
		{ tool: "search", target: "allows|seen", ms: 1500, figure: "8 matches", output: MATCHES },
	);
	agent.did();
	const [storage, withIt] = await agent.ask(STORAGE, WITH_IT);
	const place = storage?.own ? `“${storage.own}”` : (storage?.picked[0] ?? "In memory");
	const note = storage?.notes[0]?.says;
	await agent.think(
		`${place} it is${note ? `, and they add: ${note}` : ""}. Filter by age rather than by bucket, so a call counts for 60 seconds from when it was made, whatever the clock says.`,
		2600,
	);
	await agent.steps({ tool: "edit", target: "src/limit.ts", ms: 900, diff: SLIDE });
	agent.did();
	if (has(withIt, "Tests at the boundary")) {
		await agent.steps({ tool: "write", target: "test/limit.test.ts", ms: 900, content: TEST });
	}
	if (has(withIt, "A Retry-After header")) {
		await agent.steps({ tool: "edit", target: "src/server.ts", ms: 700, diff: HEADER });
	}
	if (has(withIt, "A line in the README")) {
		await agent.steps({ tool: "edit", target: "README.md", ms: 500, diff: README });
	}
	agent.did();
	await agent.steps({
		tool: "run",
		target: "npm test",
		ms: 3600,
		figure: "5 passing",
		output: [
			"> harbor@1.4.0 test",
			"",
			"✓ allows the first call",
			"✓ refuses the call over the limit",
			"✓ forgets old calls",
			"✓ slides with the minute",
			"✓ counts each key alone",
			"",
			"5 passing (1.2s)",
		],
	});
	agent.did();
	await agent.say(`The limit slides now: a call counts for 60 seconds from when it was made, whatever the clock says.

- \`src/limit.ts\` keeps the calls of the last minute, ${storage?.own || place === "In memory" ? "in memory" : `in ${place}`}, and drops older ones as it checks.
- \`handle\` in \`src/server.ts\` ${has(withIt, "A Retry-After header") ? "tells a refused caller when to come back." : "needed no change, since it already passes `now`."}

| Case | Before | After |
| --- | --- | --- |
| 120 calls, then 1 | refused | refused |
| 120 at 11:59:59, 1 at 12:00:01 | **allowed** | refused |

\`\`\`ts
limit.seen = limit.seen.filter((call) => now - call < WINDOW_MS);
\`\`\`

All 5 tests pass.`);
};

const NARROW: Diff[] = [
	{ kind: " ", number: 5, text: "export function handle(key: string, now = Date.now()): number {" },
	{ kind: "-", number: 6, text: "	const limit = limits.get(key) ?? { calls: 120, seen: [] };" },
	{ kind: "+", number: 6, text: "	const limit: Limit = limits.get(key) ?? { calls: 120, seen: [] };" },
	{ kind: " ", number: 7, text: "	limits.set(key, limit);" },
];

export const shipping: Scene = async (agent) => {
	agent.plan("ship-1.5", ["Build", "Fix what breaks", "Tag it"]);
	await agent.wait(400);
	await agent.think(
		"Build first, since the types are only checked there. Then the tests once more, then the tag.",
		2200,
	);
	await agent.steps({
		tool: "run",
		target: "npm run build",
		ms: 2600,
		failed: true,
		figure: "exit 2",
		output: [
			"> harbor@1.4.0 build",
			"> tsc --noEmit && node build.ts",
			"",
			"src/server.ts:6:8 - error TS7022: 'limit' implicitly has type 'any'",
			"  because it is referenced in its own initializer.",
			"",
			"Found 1 error in src/server.ts:6",
		],
	});
	await agent.think(
		"The empty `seen` is inferred as never[]. Naming the type settles it, and nothing else has to change.",
		2400,
	);
	const [edit] = await agent.ask({
		name: "Edit",
		asks: "May I make this edit to src/server.ts?",
		own: "No, do this instead…",
		edit: { path: "src/server.ts", diff: NARROW },
		options: [
			{ label: "Yes", about: "" },
			{ label: "Open it in the editor first", about: "" },
		],
	});
	if (edit?.own) await agent.say(`Understood, I left the file as it was. You said: ${edit.own}`);
	else await agent.steps({ tool: "edit", target: "src/server.ts", ms: 500, diff: NARROW });
	agent.did();
	await agent.steps({
		tool: "run",
		target: "npm run build && npm test",
		ms: 5200,
		figure: "5 passing",
		output: [
			"> tsc --noEmit && node build.ts",
			"bundled src/server.ts  4.1 kB",
			"bundled src/limit.ts   0.9 kB",
			"",
			"✓ allows the first call",
			"✓ refuses the call over the limit",
			"✓ forgets old calls",
			"✓ slides with the minute",
			"✓ counts each key alone",
			"",
			"5 passing (1.1s)",
		],
	});
	agent.did();
	agent.toast("casterm", "May I run the migration on your sessions database?");
	const [version] = await agent.ask({
		name: "Version",
		asks: "Which version is this?",
		options: [
			{ label: "1.5.0", about: "Callers notice: bursts across the minute are refused now.", recommended: true },
			{ label: "1.4.1", about: "A fix, as the limit was never meant to let them through." },
			{ label: "No tag yet", about: "Leave it on the branch." },
		],
	});
	const tag = version?.own ?? version?.picked[0] ?? "1.5.0";
	if (tag !== "No tag yet") {
		await agent.steps({ tool: "run", target: `git tag v${tag}`, ms: 500, figure: "done", output: [] });
	}
	agent.did();
	await agent.say(
		tag === "No tag yet"
			? "Built and tested, and still on the branch `sliding-limit`, untagged."
			: `Built, tested and tagged as **v${tag}**. Pushing the tag is yours: \`git push origin v${tag}\`.`,
	);
};

const STANDS: Record<string, { steps: string[]; done: number; thought: string; says: string }> = {
	"retry-after": {
		steps: ["Compute the wait", "Send the header", "Cover it with a test", "Say so in the README", "Release it"],
		done: 2,
		thought:
			"Two of the five steps are done. The test comes next, and it needs a clock that can be moved, which `handle` already takes.",
		says: "**retry-after** stands at 2 of 5: the wait is computed and the header goes out. Next is its test, and `handle` already takes a clock, so nothing has to change for it. Shall I write it?",
	},
	"docs-site": {
		steps: ["Pick a generator", "Move the README", "Style it", "Search", "Publish on a tag", "Redirect the old links"],
		done: 4,
		thought: "Four of the six steps are done. What is left is publishing, which waits for a decision about the domain.",
		says: "**docs-site** stands at 4 of 6: the pages, their style and the search are in place. Publishing is next, and for that I need the domain it should live on.",
	},
};

/** What you say to go on with a task, and the scene it starts, but for the task of the first message. */
export const carryOn = (task: string): string => `Carry on with ${task}`;

export function standing(prompt: string): Scene | undefined {
	const name = Object.keys(STANDS).find((task) => prompt === carryOn(task));
	const stands = name === undefined ? undefined : STANDS[name];
	if (name === undefined || !stands) return undefined;
	return async (agent) => {
		agent.plan(name, stands.steps, stands.done);
		await agent.wait(500);
		await agent.think(stands.thought, 2200);
		await agent.say(stands.says);
	};
}

export const nothingMore: Scene = async (agent) => {
	await agent.wait(500);
	await agent.say(
		"That was the whole session of this mockup. `ctrl+r` plays it again, and `shift+tab` shows it in another look.",
	);
};
