// vitest global setup: copies the built package outside the repository, so the tests run what ships and nothing
// resolves from the repository's own node_modules.
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { packageDir } from "../../build/paths.ts";

declare module "vitest" {
	export interface ProvidedContext {
		castroPackage: string;
	}
}

export default function setup(project: TestProject): () => void {
	if (!existsSync(join(packageDir, "bin", "castro.js"))) {
		throw new Error("dist/castro is missing; run npm run build first");
	}
	const root = realpathSync(mkdtempSync(join(tmpdir(), "castro-package-")));
	cpSync(packageDir, join(root, "castro"), { recursive: true });
	project.provide("castroPackage", join(root, "castro"));
	return () => rmSync(root, { recursive: true, force: true });
}
