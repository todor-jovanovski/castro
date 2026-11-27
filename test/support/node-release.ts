// vitest global setup: keeps the pinned Node's download for this Mac in .build/node-release, laid out like
// nodejs.org/dist, so tests that install Castro download it once rather than on every run.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { TestProject } from "vitest/node";
import { pinnedNode } from "../../build/node.ts";
import { workDir } from "../../build/paths.ts";
import { currentNodePlatform, DEFAULT_NODE_MIRROR } from "../../src/setup/node-runtime.ts";

declare module "vitest" {
	export interface ProvidedContext {
		/** A file: URL to use as CASTRO_NODE_MIRROR. */
		nodeMirror: string;
	}
}

export default async function setup(project: TestProject): Promise<void> {
	const pin = pinnedNode();
	const { file, sha256 } = pin.downloads[currentNodePlatform()];
	const mirror = join(workDir, "node-release");
	const path = join(mirror, `v${pin.version}`, file);
	if (!existsSync(path) || hash(readFileSync(path)) !== sha256) {
		const url = `${DEFAULT_NODE_MIRROR}/v${pin.version}/${file}`;
		const response = await fetch(url);
		if (!response.ok) throw new Error(`Could not download ${url} for the tests: HTTP ${response.status}`);
		const data = Buffer.from(await response.arrayBuffer());
		if (hash(data) !== sha256) throw new Error(`${url} does not have the SHA-256 build/node pins`);
		mkdirSync(join(mirror, `v${pin.version}`), { recursive: true });
		writeFileSync(`${path}.download`, data);
		renameSync(`${path}.download`, path);
	}
	project.provide("nodeMirror", pathToFileURL(mirror).href);
}

const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
