// Review in the editor (docs/phase-3-plan.md step 5) against a real editor server with diffview: the checkpoint where a
// review starts against your files now, which you edit on the right, with diffview's own reverts noted for the agent;
// and an earlier turn exactly, whose changes go back into your file where they still fit.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { SessionCheckpoints } from "../../src/checkpoints/checkpoints.ts";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import { test as base } from "./fixtures.ts";

const test = base.extend<{ screen: EditorConnection; project: string }>({
	/** An editor attached to the editor server, as castro editor attaches one, whose notifications are kept. */
	screen: async ({ editorServer }, use) => {
		const connection = await editorServer.connect();
		await connection.request("nvim_ui_attach", [160, 40, { ext_linegrid: true }]);
		await connection.request("nvim_exec_lua", [
			"_G.said = {} vim.notify = function(message) table.insert(_G.said, message) end",
			[],
		]);
		await use(connection);
		await connection.close();
	},
	project: async ({ editorServer }, use) => {
		const project = join(editorServer.home, "project");
		mkdirSync(project);
		const git = (...args: string[]) => execFileSync("git", ["-C", project, "-c", "core.hooksPath=/dev/null", ...args]);
		git("init", "-q", "-b", "main");
		writeFileSync(join(project, "app.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
		git("add", ".");
		git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
		await use(project);
	},
});

const lua = <T>(editor: EditorConnection, code: string, ...args: unknown[]) =>
	editor.request<T>("nvim_exec_lua", [code, args]);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until ask answers something, which nil from Lua, null here, is not. */
async function waitFor<T>(what: string, ask: () => Promise<T | null | undefined>, ms = 10_000): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) {
		const answer = await ask();
		if (answer !== undefined && answer !== null) return answer;
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await pause(100);
	}
}

/** The files the open review lists, with their status, once its file panel lists them and the first is loaded. */
const listed = (editor: EditorConnection) =>
	waitFor("The review's files", () =>
		lua<[string, string][] | undefined>(
			editor,
			`local view = require("diffview.lib").get_current_view()
			if not view or not view.cur_layout or not view.cur_layout:is_files_loaded() then return nil end
			local found = {}
			for _, file in ipairs(view.files.working) do table.insert(found, { file.path, file.status }) end
			return #found > 0 and found or nil`,
		),
	);

/** Selects a file of the open review and puts the cursor in one of its windows, on a line. */
const focus = (editor: EditorConnection, path: string, side: "a" | "b", line: number) =>
	waitFor(`${path} in the review`, () =>
		lua<boolean | undefined>(
			editor,
			`local path, side, line = ...
			local view = require("diffview.lib").get_current_view()
			local entry = vim.iter(view.files.working):find(function(file) return file.path == path end)
			if view.cur_entry ~= entry then view:set_file(entry) return nil end
			if not view.cur_layout:is_files_loaded() then return nil end
			local window = view.cur_layout[side].id
			vim.api.nvim_set_current_win(window)
			vim.api.nvim_win_set_cursor(window, { line, 0 })
			return true`,
			path,
			side,
			line,
		),
	);

const read = (path: string) => readFileSync(path, "utf8");

describe("review in the editor", () => {
	test("compares a checkpoint with your files, files git does not track included, and notes diffview's reverts", async ({
		editorServer,
		screen,
		project,
	}) => {
		const app = join(project, "app.txt");
		writeFileSync(join(project, "notes.txt"), "untracked\n");
		const checkpoints = new SessionCheckpoints(project, "s1", join(editorServer.home, "s1.index"));
		const turn = await checkpoints.startTurn(undefined);
		writeFileSync(app, "one\nTWO\nthree\nfour\nfive\nsix\nSEVEN\neight\n");
		writeFileSync(join(project, "notes.txt"), "untracked, changed\n");
		writeFileSync(join(project, "added.txt"), "new\n");

		await lua(screen, "require('castro.review').open(...)", {
			root: project,
			session: "s1",
			label: 'the turn "Shout"',
			base: turn.start,
			left_out: [{ path: "huge.bin", size: 12 * 1024 * 1024 }],
		});
		expect(await listed(screen)).toEqual([
			["added.txt", "A"],
			["app.txt", "M"],
			["notes.txt", "M"],
		]);
		expect(await lua(screen, "return _G.said")).toContain(
			"Left out of the checkpoints, as untracked files over 10 MB: huge.bin (12 MB)",
		);

		// do on the right takes a change back from the checkpoint, which autosave saves.
		await focus(screen, "app.txt", "b", 2);
		await screen.request("nvim_input", ["do"]);
		await waitFor("The change taken back", async () =>
			read(app) === "one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\neight\n" ? true : undefined,
		);
		// X in the file panel restores a whole file, as you type it there.
		await waitFor("The panel on notes.txt", () =>
			lua<boolean | null>(
				screen,
				`local view = require("diffview.lib").get_current_view()
				local entry = vim.iter(view.files.working):find(function(file) return file.path == "notes.txt" end)
				view.panel:focus()
				view.panel:set_cur_file(entry)
				view.panel:highlight_cur_file()
				local item = view:infer_cur_file(true)
				if not view.panel:is_focused() or not item or item.path ~= "notes.txt" then return nil end
				vim.api.nvim_feedkeys("X", "mx", false)
				return true`,
			),
		);
		await waitFor("The file restored", async () =>
			read(join(project, "notes.txt")) === "untracked\n" ? true : undefined,
		);
		// Without touching your index, which diffview's own restore would, as git checkout does.
		expect(execFileSync("git", ["-C", project, "status", "--porcelain"], { encoding: "utf8" })).toBe(
			" M app.txt\n?? added.txt\n?? notes.txt\n",
		);

		expect(await lua(screen, "return require('castro.review').take(...)", "s1")).toEqual([
			{ label: 'the turn "Shout"', files: { "app.txt": 1, "notes.txt": "file" } },
		]);
		expect(await lua(screen, "return require('castro.review').take(...)", "s1")).toEqual([]);
	});

	test("lists a change made in the second the checkout's index was written, which kept the file's size and times", async ({
		screen,
		project,
	}) => {
		// Times git cannot tell apart, as checkpoints' test sets them: the same size and modification time, and a change
		// time git is told not to trust.
		const git = (...args: string[]) =>
			execFileSync("git", ["-C", project, "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
		git("config", "core.trustctime", "false");
		const app = join(project, "app.txt");
		const second = 1_700_000_000;
		utimesSync(app, second + 0.2, second + 0.2);
		git("add", "app.txt");
		utimesSync(join(project, ".git", "index"), second + 0.5, second + 0.5);
		writeFileSync(app, "one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\n");
		utimesSync(app, second + 0.2, second + 0.2);

		await lua(screen, "require('castro.review').open(...)", {
			root: project,
			session: "s1",
			label: "your changes",
			base: git("rev-parse", "HEAD"),
		});
		expect(await listed(screen)).toEqual([["app.txt", "M"]]);
	});

	test("shows an earlier turn exactly, and reverts its change in your file where it still fits", async ({
		editorServer,
		screen,
		project,
	}) => {
		const app = join(project, "app.txt");
		const checkpoints = new SessionCheckpoints(project, "s2", join(editorServer.home, "s2.index"));
		const opened = await checkpoints.startTurn(undefined);
		writeFileSync(app, "one\nTWO\nthree\nfour\nfive\nsix\nSEVEN\neight\n");
		const turn = await checkpoints.endTurn({ ...opened, title: "Shout", started: 1 });
		// Changed since, above the turn's changes, and over its second one.
		writeFileSync(app, "zero\none\nTWO\nthree\nfour\nfive\nsix\nSeven!\neight\n");

		await lua(screen, "require('castro.review').open(...)", {
			root: project,
			session: "s2",
			label: 'the turn "Shout"',
			base: turn.start,
			to: turn.end,
		});
		expect(await listed(screen)).toEqual([["app.txt", "M"]]);

		await focus(screen, "app.txt", "b", 2);
		await lua(screen, "require('castro.review').revert_change()");
		expect(read(app)).toBe("zero\none\ntwo\nthree\nfour\nfive\nsix\nSeven!\neight\n");
		await focus(screen, "app.txt", "a", 7);
		await lua(screen, "require('castro.review').revert_change()");
		expect(read(app)).toBe("zero\none\ntwo\nthree\nfour\nfive\nsix\nSeven!\neight\n");
		expect(await lua(screen, "return _G.said")).toContain(
			"Did not revert the change in app.txt: its lines changed since",
		);
		expect(await lua(screen, "return require('castro.review').take(...)", "s2")).toEqual([
			{ label: 'the turn "Shout"', files: { "app.txt": 1 } },
		]);
	});
});
