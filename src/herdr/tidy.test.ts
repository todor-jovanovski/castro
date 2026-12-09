import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROCESS_TITLE } from "../setup/running.ts";
import type { HerdrApi, HerdrPane, HerdrProcessInfo } from "./api.ts";
import { type EditorPaneRecord, editorPaneRecords, recordEditorPane } from "./editor-pane-records.ts";
import { bringBackEditors, tidyEditorServers } from "./tidy.ts";

const SESSION = "/herdr/sessions/work/herdr.sock";
let home: string;
let folder: string;

beforeEach(() => {
	home = realpathSync(mkdtempSync(join(tmpdir(), "castro-tidy-")));
	folder = join(home, "project");
	mkdirSync(folder);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

/**
 * A herdr that has these panes, each running a shell with nothing in it or another program in its foreground, and
 * records what is typed into them.
 */
/** A restored pane: its folder, what runs in its foreground, and the pids herdr gives for its shell and foreground. */
interface FakePane {
	cwd: string;
	running: "shell" | "program";
	shell?: number;
	foreground?: number[];
}

function fakeHerdr(panes: Record<string, FakePane>) {
	const typed: { pane: string; text: string }[] = [];
	const api = {
		socket: SESSION,
		pane: async (id: string): Promise<HerdrPane | undefined> => {
			const pane = panes[id];
			return pane && { pane_id: id, workspace_id: "w1", tab_id: "w1:t1", cwd: pane.cwd };
		},
		processInfo: async (id: string): Promise<HerdrProcessInfo> => {
			const shell = panes[id]?.shell ?? 100;
			return {
				pane_id: id,
				shell_pid: shell,
				foreground_process_group_id: panes[id]?.running === "shell" ? shell : 200,
				foreground_processes: (panes[id]?.foreground ?? []).map((pid) => ({ pid, name: "node" })),
			};
		},
		request: async (method: string, params: { pane_id: string; text: string }) => {
			if (method === "pane.send_input") typed.push({ pane: params.pane_id, text: params.text });
			return {};
		},
	};
	return { api: api as unknown as HerdrApi, typed };
}

/** A castro editor that herdr's restart ended, which ran as the pane's own program or as a command in its shell. */
const record = (pane: string, ownsPane: boolean, cwd = folder): EditorPaneRecord => ({
	session: SESSION,
	pane,
	cwd,
	ownsPane,
	// Above macOS's highest pid, so it is gone.
	pid: 2 ** 22,
	at: 1,
});

describe("bringBackEditors", () => {
	it("runs castro editor again in the panes that came back as shells, as the editor pane's own program", async () => {
		recordEditorPane(record("w1:p1", false), home);
		recordEditorPane(record("w1:p2", true), home);
		const { api, typed } = fakeHerdr({
			"w1:p1": { cwd: folder, running: "shell" },
			"w1:p2": { cwd: folder, running: "shell" },
		});
		await bringBackEditors(api, home, "/Users/me/.castro/install/bin/castro");
		expect(typed).toEqual([
			{ pane: "w1:p1", text: "/Users/me/.castro/install/bin/castro editor" },
			{ pane: "w1:p2", text: "exec /Users/me/.castro/install/bin/castro editor" },
		]);
		expect(editorPaneRecords(SESSION, home)).toEqual([]);
	});

	it("goes to the folder castro editor ran in when the pane came back elsewhere", async () => {
		const other = join(home, "Ann's and Bob's");
		mkdirSync(other);
		recordEditorPane(record("w1:p1", false, other), home);
		const { api, typed } = fakeHerdr({ "w1:p1": { cwd: folder, running: "shell" } });
		await bringBackEditors(api, home, "/castro");
		// Each quote in the folder's name is ended, escaped and started again.
		expect(typed).toEqual([{ pane: "w1:p1", text: `cd '${home}/Ann'"'"'s and Bob'"'"'s' && /castro editor` }]);
	});

	it("leaves a pane whose castro editor still runs, as after herdr's live handoff, and keeps its record", async () => {
		const castro = spawn(process.execPath, ["-e", `process.title = "${PROCESS_TITLE}"; setInterval(() => {}, 1000)`]);
		try {
			await new Promise((resolve) => setTimeout(resolve, 300));
			recordEditorPane({ ...record("w1:p1", true), pid: castro.pid ?? 0, at: Date.now() }, home);
			recordEditorPane({ ...record("w1:p2", false), pid: castro.pid ?? 0, at: Date.now() }, home);
			// As the pane's own program, castro editor leads the pane's process group, so herdr shows it as the shell; run
			// in a shell, it is among the foreground processes.
			const { api, typed } = fakeHerdr({
				"w1:p1": { cwd: folder, running: "shell", shell: castro.pid },
				"w1:p2": { cwd: folder, running: "program", foreground: [castro.pid ?? 0] },
			});
			await bringBackEditors(api, home, "/castro");
			expect(typed).toEqual([]);
			expect(
				editorPaneRecords(SESSION, home)
					.map((kept) => kept.pane)
					.sort(),
			).toEqual(["w1:p1", "w1:p2"]);
		} finally {
			castro.kill();
		}
	});

	it("brings back the editor of a pane whose castro editor herdr's restart ended but is still exiting", async () => {
		const castro = spawn(process.execPath, ["-e", `process.title = "${PROCESS_TITLE}"; setInterval(() => {}, 1000)`]);
		try {
			await new Promise((resolve) => setTimeout(resolve, 300));
			recordEditorPane({ ...record("w1:p1", false), pid: castro.pid ?? 0, at: Date.now() }, home);
			// The restored pane runs a new shell, without the castro editor the old one ran.
			const { api, typed } = fakeHerdr({ "w1:p1": { cwd: folder, running: "shell" } });
			await bringBackEditors(api, home, "/castro");
			expect(typed).toEqual([{ pane: "w1:p1", text: "/castro editor" }]);
		} finally {
			castro.kill();
		}
	});

	it("types into no pane running another program, and forgets the records of panes herdr lost", async () => {
		recordEditorPane(record("w1:p1", false), home);
		recordEditorPane(record("w1:p9", true), home);
		const { api, typed } = fakeHerdr({ "w1:p1": { cwd: folder, running: "program" } });
		// It waits a while for the shell, which what its startup files run can hold the foreground from for a moment.
		await bringBackEditors(api, home, "/castro", 300);
		expect(typed).toEqual([]);
		expect(editorPaneRecords(SESSION, home).map((kept) => kept.pane)).toEqual(["w1:p1"]);
	});

	it("waits for a restored shell that is still starting, as what its startup files run holds the foreground", async () => {
		recordEditorPane(record("w1:p1", false), home);
		const panes: Record<string, { cwd: string; running: "shell" | "program" }> = {
			"w1:p1": { cwd: folder, running: "program" },
		};
		const { api, typed } = fakeHerdr(panes);
		setTimeout(() => {
			panes["w1:p1"] = { cwd: folder, running: "shell" };
		}, 300);
		await bringBackEditors(api, home, "/castro", 5000);
		expect(typed).toEqual([{ pane: "w1:p1", text: "/castro editor" }]);
	});

	it("leaves the records of another herdr session alone", async () => {
		recordEditorPane({ ...record("w1:p1", false), session: "/herdr/herdr.sock" }, home);
		const { api, typed } = fakeHerdr({});
		await bringBackEditors(api, home, "/castro");
		expect(typed).toEqual([]);
		expect(editorPaneRecords("/herdr/herdr.sock", home)).toHaveLength(1);
	});
});

describe("tidyEditorServers", () => {
	/** A herdr with no workspaces, whose listing of them takes a moment, counting the passes made and how many at once. */
	function slowHerdr(session = SESSION) {
		const counts = { passes: 0, running: 0, most: 0 };
		const api = {
			socket: session,
			workspaces: async () => {
				counts.passes++;
				counts.most = Math.max(counts.most, ++counts.running);
				await new Promise((resolve) => setTimeout(resolve, 300));
				counts.running--;
				return [];
			},
			panes: async () => [],
		};
		return { api: api as unknown as HerdrApi, counts };
	}

	it("runs one pass at a time in a herdr session, and another for the hooks that ran meanwhile", async () => {
		const { api, counts } = slowHerdr();
		const first = tidyEditorServers(api, home);
		while (counts.running === 0) await new Promise((resolve) => setTimeout(resolve, 10));
		// Hooks that find a pass running ask for another and return at once.
		await Promise.all([tidyEditorServers(api, home), tidyEditorServers(api, home)]);
		expect(counts.running).toBe(1);
		await first;
		expect(counts).toEqual({ passes: 2, running: 0, most: 1 });
	});

	it("forgets the editors recorded in herdr sessions that were deleted", async () => {
		const kept = join(home, "herdr", "sessions", "kept", "herdr.sock");
		mkdirSync(join(kept, ".."), { recursive: true });
		recordEditorPane({ ...record("w1:p1", false), session: kept }, home);
		recordEditorPane(
			{ ...record("w1:p1", false), session: join(home, "herdr", "sessions", "deleted", "herdr.sock") },
			home,
		);
		await tidyEditorServers(slowHerdr().api, home);
		expect(editorPaneRecords(kept, home)).toHaveLength(1);
		expect(editorPaneRecords(join(home, "herdr", "sessions", "deleted", "herdr.sock"), home)).toEqual([]);
	});
});
