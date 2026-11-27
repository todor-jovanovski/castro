// vitest global setup: the pinned Node's and Neovim's downloads for this Mac, kept in .build so tests that install
// Castro download each once rather than on every run, and the pinned Neovim extracted, which the Neovim tests run as
// editor servers do.
import type { TestProject } from "vitest/node";
import { extractRuntime, keepRelease } from "../../build/runtime-cache.ts";
import { pinnedNeovim, pinnedNode } from "../../build/runtimes.ts";
import { NEOVIM, NODE } from "../../src/setup/runtimes.ts";

declare module "vitest" {
	export interface ProvidedContext {
		/** A file: URL to use as CASTRO_NODE_MIRROR. */
		nodeMirror: string;
		/** A file: URL to use as CASTRO_NEOVIM_MIRROR. */
		neovimMirror: string;
		/** Castro's pinned Neovim, extracted. */
		neovimProgram: string;
		/** Castro's pinned Node, extracted. */
		nodeProgram: string;
	}
}

export default async function setup(project: TestProject): Promise<void> {
	const node = pinnedNode();
	project.provide("nodeMirror", await keepRelease(NODE, node));
	project.provide("nodeProgram", extractRuntime(NODE, node));
	const neovim = pinnedNeovim();
	project.provide("neovimMirror", await keepRelease(NEOVIM, neovim));
	project.provide("neovimProgram", extractRuntime(NEOVIM, neovim));
}
