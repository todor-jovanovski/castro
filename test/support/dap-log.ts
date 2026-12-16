// nvim-dap's logs under a folder, as editor servers started with CASTRO_DAP_LOG_LEVEL=DEBUG write every message there,
// for a test's failure seen only on CI.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The app's output, ten lines a second, and the hundreds of Node's own scripts js-debug says it loaded. */
function noise(entry: string): boolean {
	return (
		/event = "loadedSource"/.test(entry) || (/event = "output"/.test(entry) && /category = "std(out|err)"/.test(entry))
	);
}

/** The ends of the nvim-dap logs under a folder, without the noise. */
export function dapLogs(folder: string): string {
	return globSync("**/dap.log", { cwd: folder })
		.map((file) =>
			readFileSync(join(folder, file), "utf8")
				.split(/^(?=\[[A-Z]+\] )/m)
				.filter((entry) => !noise(entry))
				.join("")
				.slice(-40_000),
		)
		.join("\n");
}
