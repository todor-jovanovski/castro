import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	changedFiles,
	checkpointedSessions,
	deleteSessionCheckpoints,
	LEFT_OUT_BYTES,
	resolveCommit,
	SessionCheckpoints,
	snapshot,
	turnsOfSession,
} from "./checkpoints.ts";

let root: string;
let index: string;

const git = (...args: string[]) =>
	execFileSync("git", ["-C", root, "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();

beforeEach(() => {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "castro-checkpoints-")));
	root = join(folder, "repo");
	index = join(folder, "index", "session.index");
	mkdirSync(root);
	git("init", "-q", "-b", "main");
	writeFileSync(join(root, "tracked.txt"), "one\n");
	writeFileSync(join(root, ".gitignore"), "ignored/\n");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
});
afterEach(() => rmSync(join(root, ".."), { recursive: true, force: true }));

const show = (commit: string, path: string) => git("show", `${commit}:${path}`);

describe("checkpoints", () => {
	test("record what each turn changed, exactly, with your changes between turns apart", async () => {
		const checkpoints = new SessionCheckpoints(root, "s1", index);
		const first = await checkpoints.startTurn("task-1");
		expect(first.turn).toBe(1);
		writeFileSync(join(root, "tracked.txt"), "one\ntwo\n");
		writeFileSync(join(root, "new.txt"), "untracked\n");
		mkdirSync(join(root, "ignored"));
		writeFileSync(join(root, "ignored", "cache.txt"), "ignored\n");
		const one = await checkpoints.endTurn({ ...first, task: "task-1", title: "Add two\n\nmore", started: 1 });
		expect(one).toMatchObject({ turn: 1, title: "Add two", files: 2, task: "task-1", session: "s1" });
		expect(await changedFiles(root, one.start, one.end)).toEqual([
			{ path: "new.txt", status: "added" },
			{ path: "tracked.txt", status: "modified" },
		]);
		expect(show(one.end, "new.txt")).toBe("untracked");

		// Nothing changed between turns: the next starts where the last ended.
		const second = await checkpoints.startTurn(undefined);
		expect(second).toMatchObject({ turn: 2, start: one.end });
		const two = await checkpoints.endTurn({ ...second, title: "Nothing", started: 2 });
		expect(two.files).toBe(0);

		// Your change between turns is a checkpoint of its own, which the next turn starts from.
		writeFileSync(join(root, "tracked.txt"), "yours\n");
		const third = await checkpoints.startTurn(undefined);
		expect(third.start).not.toBe(two.end);
		expect(git("log", "-1", "--format=%s", third.start)).toBe("Before turn 3");
		rmSync(join(root, "new.txt"));
		const three = await checkpoints.endTurn({ ...third, title: "Remove it", started: 3 });
		expect(await changedFiles(root, three.start, three.end)).toEqual([{ path: "new.txt", status: "deleted" }]);

		expect((await turnsOfSession(root, "s1")).map((turn) => [turn.turn, turn.title, turn.files])).toEqual([
			[1, "Add two", 2],
			[2, "Nothing", 0],
			[3, "Remove it", 1],
		]);
		// Your index, branch and stash are as they were.
		expect(git("status", "--porcelain")).toBe("M tracked.txt");
		expect(git("stash", "list")).toBe("");
		expect(git("branch", "--format=%(refname:short)")).toBe("main");
	});

	test("see a change made in the second the checkout's index was written, which kept the file's size and times", async () => {
		// Times git cannot tell apart, as when you change a file in the second after git add wrote it: the same size, the
		// same modification time, and a change time git is told not to trust, as it is on some file systems.
		git("config", "core.trustctime", "false");
		const tracked = join(root, "tracked.txt");
		const second = 1_700_000_000;
		utimesSync(tracked, second + 0.2, second + 0.2);
		git("add", "tracked.txt");
		utimesSync(join(root, ".git", "index"), second + 0.5, second + 0.5);
		writeFileSync(tracked, "two\n");
		utimesSync(tracked, second + 0.2, second + 0.2);

		const { tree } = await snapshot(root, index);
		expect(show(tree, "tracked.txt")).toBe("two");
	});

	test("leave out untracked files over 10 MB, and name them", async () => {
		const checkpoints = new SessionCheckpoints(root, "s1", index);
		writeFileSync(join(root, "grows.bin"), "small\n");
		const first = await checkpoints.startTurn(undefined);
		expect(show(first.start, "grows.bin")).toBe("small");
		truncateSync(join(root, "grows.bin"), LEFT_OUT_BYTES + 1);
		writeFileSync(join(root, "big.bin"), "");
		truncateSync(join(root, "big.bin"), LEFT_OUT_BYTES + 1);
		const one = await checkpoints.endTurn({ ...first, title: "Grow", started: 1 });
		expect(one.leftOut).toEqual([
			{ path: "big.bin", size: LEFT_OUT_BYTES + 1 },
			{ path: "grows.bin", size: LEFT_OUT_BYTES + 1 },
		]);
		expect(git("ls-tree", "--name-only", one.end).split("\n")).toEqual([".gitignore", "tracked.txt"]);
		expect((await turnsOfSession(root, "s1"))[0]?.leftOut).toEqual(one.leftOut);
	});

	test("leaves out repositories of their own, also one without a commit, which git cannot add", async () => {
		const checkpoints = new SessionCheckpoints(root, "s1", index);
		execFileSync("git", ["init", "-q", join(root, "nested")]);
		writeFileSync(join(root, "nested", "theirs.txt"), "theirs\n");
		const opened = await checkpoints.startTurn(undefined);
		writeFileSync(join(root, "mine.txt"), "mine\n");
		const turn = await checkpoints.endTurn({ ...opened, title: "Add mine", started: 1 });
		expect(await changedFiles(root, turn.start, turn.end)).toEqual([{ path: "mine.txt", status: "added" }]);
		expect(turn.leftOut).toEqual([]);
	});

	test("carry a resumed session's turns on, and are listed for retention and deleted", async () => {
		const first = new SessionCheckpoints(root, "s1", index);
		const opened = await first.startTurn("task-1");
		await first.endTurn({ ...opened, task: "task-1", title: "One", started: 1 });
		// The next process, with an index of its own.
		const resumed = new SessionCheckpoints(root, "s1", `${index}.2`);
		const next = await resumed.startTurn("task-2");
		expect(next.turn).toBe(2);
		await resumed.endTurn({ ...next, task: "task-2", title: "Two", started: 2 });

		const [facts] = await checkpointedSessions(root);
		expect(facts).toMatchObject({ session: "s1", tasks: ["task-1", "task-2"] });
		expect(facts?.time).toBeGreaterThan(Date.now() - 60_000);
		await deleteSessionCheckpoints(root, "s1");
		expect(await resolveCommit(root, "refs/castro/sessions/s1")).toBeUndefined();
		expect(await turnsOfSession(root, "s1")).toEqual([]);
		expect(readFileSync(join(root, "tracked.txt"), "utf8")).toBe("one\n");
	});
});
