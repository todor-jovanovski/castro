import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { SessionCheckpoints } from "../checkpoints/checkpoints.ts";
import { undoTurn } from "./undo-turn.ts";

let root: string;

beforeEach(() => {
	root = join(realpathSync(mkdtempSync(join(tmpdir(), "castro-undo-"))), "repo");
	mkdirSync(root);
	const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "core.hooksPath=/dev/null", ...args]);
	git("init", "-q");
	writeFileSync(join(root, "kept.txt"), "a\nb\nc\nd\ne\nf\ng\nh\n");
	writeFileSync(join(root, "mine.txt"), "one\ntwo\n");
	writeFileSync(join(root, "clash.txt"), "x\n");
	writeFileSync(join(root, "gone.txt"), "deleted by the turn\n");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
});
afterEach(() => rmSync(join(root, ".."), { recursive: true, force: true }));

const read = (name: string) => readFileSync(join(root, name), "utf8");

test("undoing a turn puts back what it changed, around what changed since, and names what it cannot", async () => {
	const checkpoints = new SessionCheckpoints(root, "s1", join(root, "..", "s1.index"));
	const opened = await checkpoints.startTurn(undefined);
	writeFileSync(join(root, "kept.txt"), "a\nB\nc\nd\ne\nf\ng\nh\n");
	writeFileSync(join(root, "mine.txt"), "one\nTWO\n");
	writeFileSync(join(root, "clash.txt"), "y\n");
	writeFileSync(join(root, "new.txt"), "created\n");
	rmSync(join(root, "gone.txt"));
	const turn = await checkpoints.endTurn({ ...opened, title: "Change things", started: 1 });
	// Changed since: elsewhere in one file, over the turn's change in another.
	writeFileSync(join(root, "kept.txt"), "a\nB\nc\nd\ne\nf\ng\nH\n");
	writeFileSync(join(root, "clash.txt"), "z\n");

	const undone = await undoTurn(root, turn, undefined);
	expect(undone.undone.sort()).toEqual(["gone.txt", "kept.txt", "mine.txt", "new.txt"]);
	expect(undone.left).toEqual([{ path: "clash.txt", why: "it changed since where the turn changed it" }]);
	expect(read("kept.txt")).toBe("a\nb\nc\nd\ne\nf\ng\nH\n");
	expect(read("mine.txt")).toBe("one\ntwo\n");
	expect(read("clash.txt")).toBe("z\n");
	expect(read("gone.txt")).toBe("deleted by the turn\n");
	expect(existsSync(join(root, "new.txt"))).toBe(false);
});

test("undoing a turn keeps line endings that git changes for its own copy", async () => {
	const checkpoints = new SessionCheckpoints(root, "s1", join(root, "..", "s1.index"));
	writeFileSync(join(root, ".gitattributes"), "* text=auto\n");
	writeFileSync(join(root, "a.cs"), "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n");
	const opened = await checkpoints.startTurn(undefined);
	writeFileSync(join(root, "a.cs"), "ONE\r\ntwo\r\nthree\r\nfour\r\nfive\r\n");
	const turn = await checkpoints.endTurn({ ...opened, title: "Shout", started: 1 });
	writeFileSync(join(root, "a.cs"), "ONE\r\ntwo\r\nthree\r\nfour\r\nFIVE\r\n");

	expect(await undoTurn(root, turn, undefined)).toEqual({ undone: ["a.cs"], left: [] });
	expect(read("a.cs")).toBe("one\r\ntwo\r\nthree\r\nfour\r\nFIVE\r\n");
});
