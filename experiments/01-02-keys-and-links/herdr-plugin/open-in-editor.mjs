// herdr runs this when a file:// link is Ctrl+clicked: it opens the file at its line in the editor server.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const EXP_DIR = "/tmp/castro-exp01";
const log = (line) => appendFileSync(`${EXP_DIR}/events.log`, `link ${line}\n`);

const clicked = process.env.HERDR_PLUGIN_CLICKED_URL ?? "";
log(`clicked ${clicked}`);
log(`context ${process.env.HERDR_PLUGIN_CONTEXT_JSON ?? ""}`);

const url = new URL(clicked);
const path = fileURLToPath(url);
const line = Number(/^#L(\d+)$/.exec(url.hash)?.[1] ?? 0);
const vimString = (s) => `'${s.replaceAll("'", "''")}'`;

try {
	execFileSync("nvim", ["--server", `${EXP_DIR}/editor.sock`, "--remote-expr", `v:lua.castro_open(${vimString(path)}, ${line})`], {
		timeout: 3000,
	});
	log(`opened ${path} line ${line}`);
} catch (error) {
	log(`failed: ${error.message}`);
	process.exit(1);
}
