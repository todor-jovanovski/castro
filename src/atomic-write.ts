// Writing a file so a reader only ever finds it whole: into a temporary file beside it, then renamed over it.
import { mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Writes a file whole. A link is written through, so a configuration file kept elsewhere and linked into place, as
 * dotfile managers do, stays where it is, and an existing file keeps its permissions.
 */
export function writeFileAtomically(path: string, content: string | Uint8Array): void {
	const target = resolvedPath(path);
	mkdirSync(dirname(target), { recursive: true });
	const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.tmp`);
	try {
		writeFileSync(temporary, content, { mode: modeOf(target) });
		renameSync(temporary, target);
	} finally {
		rmSync(temporary, { force: true });
	}
}

function resolvedPath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

function modeOf(path: string): number | undefined {
	try {
		return statSync(path).mode & 0o777;
	} catch {
		return undefined;
	}
}
