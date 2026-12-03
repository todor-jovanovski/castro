import { test as base, inject } from "vitest";
import { CastroSandbox } from "../support/sandbox.ts";

export const test = base.extend<{ sandbox: CastroSandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: async ({}, use) => {
		const sandbox = new CastroSandbox(inject("castroPackage"));
		await use(sandbox);
		await sandbox.dispose();
	},
});
