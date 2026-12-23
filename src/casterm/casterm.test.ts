import { mkdtempSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { EditorState } from "../agent/location-line.ts";
import { CastermApi, castermPlace } from "./api.ts";
import { followLocation, proposeEdit, showReview, takeReverts } from "./editor.ts";
import { castermLanguages } from "./languages.ts";
import { CastermChannel } from "./reporting.ts";
import { castermRunPanes } from "./runs.ts";

let server: Server;
let socket: string;
/** The connections that hear where you are. */
let followers: Socket[];
let asked: { method: string; params: Record<string, unknown> }[];
/** What Casterm answers each method, one after the other and the last again; one that is undefined never answers. */
let answers: Record<string, unknown[]>;

const state = {
	sessions: [{ id: 1, name: "a", root: "/a", tabs: [{ id: 5, layout: { children: [2, { children: [3, 4] }] } }] }],
	panes: [2, 3, 4].map((id) => ({ id, title: "", cwd: "/a" })),
};

beforeEach(async () => {
	socket = join(mkdtempSync(join(tmpdir(), "casterm-")), "s");
	asked = [];
	followers = [];
	answers = { state: [state], "new-tab": [{ pane: 9 }] };
	server = createServer((client) => {
		client.once("data", (data) => {
			const { id, method, params } = JSON.parse(data.toString());
			asked.push({ method, params });
			if (method === "subscribe") {
				client.write(`${JSON.stringify({ id, result: null })}\n`);
				return void followers.push(client);
			}
			const left = answers[method] ?? [null];
			const result = left.length > 1 ? left.shift() : left[0];
			if (result === undefined) return;
			const reply = method === "focus" ? { id, error: "no such pane" } : { id, result };
			client.end(`${JSON.stringify(reply)}\n`);
		});
	});
	await new Promise<void>((resolve) => server.listen(socket, resolve));
});

afterEach(() => {
	for (const follower of followers) follower.destroy();
	server.close();
});

test("an agent is in Casterm when it has its socket and its pane", () => {
	expect(castermPlace({ CASTERM_SOCKET: "/s", CASTERM_PANE: "3" })).toEqual({ socket: "/s", pane: 3 });
	expect(castermPlace({ CASTERM_SOCKET: "/s" })).toBeUndefined();
});

test("a pane's session is found through nested splits, and errors are Casterm's own", async () => {
	const api = new CastermApi(socket);
	expect((await api.sessionOf(4))?.id).toBe(1);
	expect(await api.sessionOf(8)).toBeUndefined();
	await expect(api.focus(8)).rejects.toThrow("no such pane");
});

test("a run opens among its session's runs with its environment", async () => {
	const panes = castermRunPanes(new CastermApi(socket), 1);
	await panes.start({ name: "npm:dev", cwd: "/a", env: { CASTRO_RUN_DIR: "/r" } });
	const { command, ...params } = (asked[0]?.params ?? {}) as { command?: string[] };
	expect(command?.at(-1)).toBe("__run");
	expect(params).toMatchObject({ session: 1, run: "npm:dev", env: { CASTRO_RUN_DIR: "/r" }, background: true });
	expect(await panes.isOpen("4")).toBe(true);
	expect(await panes.isOpen("8")).toBe(false);
});

test("states reach Casterm in order, with the session's title and how to resume it", async () => {
	const channel = new CastermChannel({ socket, pane: 3 });
	const session = { id: "s", path: "/s.jsonl", resumeArgv: ["castro", "--session", "/s.jsonl"] };
	channel.send({ kind: "title", title: "Fix the login" });
	channel.send({ kind: "state", state: "working", message: undefined, session });
	await channel.sendLast({ kind: "state", state: "blocked", message: "Which flow?", session });
	expect(asked.map(({ params }) => [params.state, params.message])).toEqual([
		["working", "Fix the login"],
		["blocked", "Which flow?"],
	]);
	expect(asked[0]?.params.resume).toEqual(session.resumeArgv);
});

test("a language tool waits out a server that loads, saying what it does", async () => {
	const place = { path: "/a/b.ts", line: 3, column: 5, text: "greet();" };
	answers.usages = [{ loading: "roslyn: Loading a.sln 40%" }, { places: [place], elsewhere: ["csharp:/x.cs"] }];
	const said: string[] = [];
	const symbol = { path: "/a/a.ts", line: 1, symbol: "greet", occurrence: 2 };
	const found = await castermLanguages(new CastermApi(socket)).usages(symbol, { onProgress: (it) => said.push(it) });
	expect(found).toEqual({ files: [place], others: ["csharp:/x.cs"] });
	expect(said).toEqual(["roslyn: Loading a.sln 40%"]);
	expect(asked[1]?.params).toEqual({ path: "/a/a.ts", line: 1, name: "greet", occurrence: 2, wait: 2 });
});

test("a language tool that is given up on no longer waits", async () => {
	answers.definition = [undefined];
	const given = new AbortController();
	const asking = castermLanguages(new CastermApi(socket)).definition(
		{ path: "/a/a.ts", line: 1, symbol: "greet" },
		{ signal: given.signal },
	);
	setTimeout(() => given.abort(), 50);
	await expect(asking).rejects.toThrow("aborted");
});

test("the agent hears where you are, however its lines arrive, and again after Casterm was away", async () => {
	const heard: EditorState[] = [];
	const unfollow = followLocation({ socket, pane: 3 }, (state) => heard.push(state));
	const tell = (data: unknown) => `${JSON.stringify({ event: { type: "location", data } })}\n`;
	const location = { path: "/a/é.ts", line: 3, column: 1, errors: 0 };
	try {
		await expect.poll(() => followers.length).toBe(1);
		expect(asked[0]).toEqual({ method: "subscribe", params: { window: false, pane: 3 } });
		const lines = Buffer.from(tell(null) + tell(location));
		followers[0]?.write(lines.subarray(0, 70));
		await expect.poll(() => heard).toEqual([{ attached: false }]);
		followers[0]?.write(lines.subarray(70));
		await expect.poll(() => heard.at(-1)).toEqual({ attached: true, location });
		followers[0]?.destroy();
		await expect.poll(() => followers.length, { timeout: 3000 }).toBe(2);
		expect(heard).toHaveLength(2);
	} finally {
		unfollow();
	}
});

test("a review opens for its session, whose reverts come back by review and file", async () => {
	const api = new CastermApi(socket);
	const review = { root: "/a", session: "s", label: "this session", base: "b0", leftOut: [{ path: "x", size: 1 }] };
	await showReview(api, 3, review);
	expect(asked[0]?.params).toEqual({ base: "b0", title: "this session", conversation: "s", cwd: "/a", pane: 3 });
	answers.reverted = [
		{
			reverted: [
				{ review: "this session", path: "a.ts", changes: 2 },
				{ review: 'the turn "Add it"', path: "a.ts" },
				{ review: "this session", path: "b.ts" },
			],
		},
	];
	expect(await takeReverts(api, "s", 1000)).toEqual([
		{ label: "this session", files: { "a.ts": 2, "b.ts": "file" } },
		{ label: 'the turn "Add it"', files: { "a.ts": "file" } },
	]);
});

test("a proposed edit is accepted, rejected with a reason or closed there", async () => {
	answers.propose = [
		{ accepted: true, reason: "" },
		{ accepted: false, reason: "Use the helper" },
		{ accepted: false, closed: true, reason: "" },
	];
	const propose = () =>
		proposeEdit(new CastermApi(socket), 3, { path: "/a/a.ts", file: "/t/a.ts" }, new AbortController().signal);
	expect([await propose(), await propose(), await propose()]).toEqual([
		{ accept: true },
		{ reject: "Use the helper" },
		{ closed: true },
	]);
	expect(asked[0]?.params).toEqual({ path: "/a/a.ts", text: "/t/a.ts", pane: 3 });
});
