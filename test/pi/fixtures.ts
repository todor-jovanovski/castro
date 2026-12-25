import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, inject } from "vitest";
import { CastroSandbox } from "../support/sandbox.ts";

/** Gives a fixture its sandbox, and fails what used it when Castro's look could not draw something there. */
export async function useSandbox(use: (sandbox: CastroSandbox) => Promise<void>): Promise<void> {
	const sandbox = new CastroSandbox(inject("castroPackage"));
	try {
		await use(sandbox);
		// What the look cannot draw shows as pi draws it, so only the log tells.
		const log = join(sandbox.home, ".castro", "logs", "castro.log");
		const undrawn = existsSync(log)
			? /look: could not draw[\s\S]*?(?=\n\d{4}-|$)/.exec(readFileSync(log, "utf8"))
			: null;
		if (undrawn) throw new Error(undrawn[0]);
	} finally {
		await sandbox.dispose();
	}
}

export const test = base.extend<{ sandbox: CastroSandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: ({}, use) => useSandbox(use),
});
