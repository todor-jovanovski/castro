// The throwaway folders of the tests that run castro, herdr and Neovim: their homes, and the built package they run.
// They are in /tmp rather than the longer os.tmpdir(), since sockets live in them and macOS limits a socket's path to
// 104 bytes.
// As a vitest global setup, it removes those of runs that were ended before they could, as with Ctrl+C, each of which
// may hold an installed Castro.
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/** Whose folder it is: herdr's, a sandbox for castro, Neovim's, that Neovim's temporary files, or the package. */
const KINDS = ["herdr", "s", "n", "t", "package"] as const;

/** Far longer than a run takes, so the folders of one beside this one stay. */
const LEFT_BEHIND_AFTER_MS = 6 * 60 * 60 * 1000;

export function throwawayFolder(kind: (typeof KINDS)[number]): string {
	return realpathSync(mkdtempSync(`/tmp/castro-${kind}-`));
}

export default function setup(): void {
	const throwaway = new RegExp(`^castro-(${KINDS.join("|")})-\\w{6}$`);
	for (const name of readdirSync("/tmp/")) {
		if (!throwaway.test(name)) continue;
		const folder = join("/tmp", name);
		const changed = statSync(folder, { throwIfNoEntry: false })?.mtimeMs;
		if (changed === undefined || Date.now() - changed < LEFT_BEHIND_AFTER_MS) continue;
		try {
			rmSync(folder, { recursive: true, force: true });
		} catch {
			// Something left running still writes to it, so it is the next run's to remove.
		}
	}
}
