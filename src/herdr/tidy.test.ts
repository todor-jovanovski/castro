import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HerdrApi, HerdrPane, HerdrProcessInfo } from "./api.ts";
import { type EditorPaneRecord, editorPaneRecords, recordEditorPane } from "./editor-pane-records.ts";
import { bringBackEditors } from "./tidy.ts";

const SESSION = "/herdr/sessions/work/herdr.sock";
let home: string;
let folder: string;

beforeEach(() => {
	home = realpathSync(mkdtempSync(join(tmpdir(), "castro-tidy-")));
	folder = join(home, "project");
	mkdirSync(folder);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

/** A herdr that has these panes, each running what it says, and records what is typed into them. */
function fakeHerdr(panes: Record<string, { cwd: string; running: "shell" | "editor" }>) {
	const typed: { pane: string; text: string }[] = [];
	const api = {
		socket: SESSION,
		pane: async (id: string): Promise<HerdrPane | undefined> => {
			const pane = panes[id];
			return pane && { pane_id: id, workspace_id: "w1", tab_id: "w1:t1", cwd: pane.cwd };
		},
		processInfo: async (id: string): Promise<HerdrProcessInfo> => ({
			pane_id: id,
			shell_pid: 100,
			foreground_process_group_id: panes[id]?.running === "shell" ? 100 : 200,
		}),
		request: async (method: string, params: { pane_id: string; text: string }) => {
			if (method === "pane.send_input") typed.push({ pane: params.pane_id, text: params.text });
			return {};
		},
	};
	return { api: api as unknown as HerdrApi, typed };
}

const record = (pane: string, editorPane: boolean, cwd = folder): EditorPaneRecord => ({
	session: SESSION,
	pane,
	cwd,
	editorPane,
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
		const other = join(home, "it's elsewhere");
		mkdirSync(other);
		recordEditorPane(record("w1:p1", false, other), home);
		const { api, typed } = fakeHerdr({ "w1:p1": { cwd: folder, running: "shell" } });
		await bringBackEditors(api, home, "/castro");
		expect(typed).toEqual([{ pane: "w1:p1", text: `cd '${other.replace("'", `'"'"'`)}' && /castro editor` }]);
	});

	it("keeps the record of an editor still running, as after herdr's live handoff, and forgets one herdr lost", async () => {
		recordEditorPane(record("w1:p1", true), home);
		recordEditorPane(record("w1:p9", true), home);
		const { api, typed } = fakeHerdr({ "w1:p1": { cwd: folder, running: "editor" } });
		await bringBackEditors(api, home, "/castro");
		expect(typed).toEqual([]);
		expect(editorPaneRecords(SESSION, home).map((kept) => kept.pane)).toEqual(["w1:p1"]);
	});

	it("leaves the records of another herdr session alone", async () => {
		recordEditorPane({ ...record("w1:p1", false), session: "/herdr/herdr.sock" }, home);
		const { api, typed } = fakeHerdr({});
		await bringBackEditors(api, home, "/castro");
		expect(typed).toEqual([]);
		expect(editorPaneRecords("/herdr/herdr.sock", home)).toHaveLength(1);
	});
});
