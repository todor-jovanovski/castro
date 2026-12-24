import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, inject } from "vitest";
import { CastroSandbox } from "../support/sandbox.ts";

export const test = base.extend<{ sandbox: CastroSandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: async ({}, use) => {
		const sandbox = new CastroSandbox(inject("castroPackage"));
		await use(sandbox);
		const log = join(sandbox.home, ".castro", "logs", "castro.log");
		const undrawn = existsSync(log)
			? /look: could not draw[\s\S]*?(?=\n\d{4}-|$)/.exec(readFileSync(log, "utf8"))
			: null;
		await sandbox.dispose();
		// What the look cannot draw shows as pi draws it, so only the log tells.
		if (undrawn) throw new Error(undrawn[0]);
	},
});
