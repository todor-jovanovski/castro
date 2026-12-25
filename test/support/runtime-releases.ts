// vitest global setup: the pinned runtimes' downloads for this Mac, kept in .build so tests that install Castro download
// each once rather than on every run, and the pinned ripgrep and fd extracted, for agents of a Castro not installed.
import type { TestProject } from "vitest/node";
import { keepRelease, pinnedProgram } from "../../build/runtime-cache.ts";
import { pinned } from "../../build/runtimes.ts";
import { FD, RIPGREP, RUNTIMES } from "../../src/setup/runtimes.ts";

declare module "vitest" {
	export interface ProvidedContext {
		/** The environment that has Castro's installer take each runtime from the downloads kept here. */
		runtimeMirrors: Record<string, string>;
		/** Castro's pinned ripgrep and fd, extracted. */
		searchTools: string[];
	}
}

export default async function setup(project: TestProject): Promise<void> {
	const mirrors: Record<string, string> = {};
	for (const runtime of RUNTIMES) mirrors[runtime.mirrorVariable] = await keepRelease(runtime, pinned(runtime));
	project.provide("runtimeMirrors", mirrors);
	project.provide("searchTools", [await pinnedProgram(RIPGREP), await pinnedProgram(FD)]);
}
