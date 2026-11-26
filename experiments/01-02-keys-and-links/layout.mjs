// Started in the background by start-session.sh: waits for the castro-test server, then lays out the test panes.
//   tab "keys":  keylog | editor
//   tab "links": castro (fullscreen) over castro (regular TUI) | editor (a second UI on the same editor server)
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const editorUi = "nvim --server /tmp/castro-exp01/editor.sock --remote-ui";
const castro = `castro --model faux/echo -e ${here}/pi-aids.ts`;

const herdr = (...args) => {
	const out = execFileSync("herdr", ["--session", "castro-test", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	return out.trim() ? JSON.parse(out).result : undefined;
};

async function firstPane() {
	for (let attempt = 0; attempt < 100; attempt++) {
		try {
			const pane = herdr("pane", "list").panes[0];
			if (pane) return pane;
		} catch {}
		await sleep(200);
	}
	throw new Error("castro-test server did not start");
}

const split = (pane, direction) => herdr("pane", "split", pane, "--direction", direction, "--cwd", repo, "--no-focus").pane.pane_id;
const start = (pane, label, command) => {
	herdr("pane", "rename", pane, label);
	herdr("pane", "run", pane, command);
};

const keylog = await firstPane();
await sleep(500); // let the first shell reach its prompt
herdr("tab", "rename", keylog.tab_id, "keys");
start(split(keylog.pane_id, "right"), "editor", editorUi);
start(keylog.pane_id, "keylog", `node ${here}/keylog.mjs`);

const links = herdr("tab", "create", "--workspace", keylog.workspace_id, "--cwd", repo, "--label", "links", "--focus");
const fullscreen = links.root_pane.pane_id;
const editor = split(fullscreen, "right");
const regular = split(fullscreen, "down");
await sleep(500);
start(fullscreen, "castro fullscreen", castro);
start(regular, "castro regular", `${castro} --tui-mode regular`);
start(editor, "editor", editorUi);
