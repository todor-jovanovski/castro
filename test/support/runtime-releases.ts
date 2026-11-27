// vitest global setup: keeps the pinned Node's and Neovim's downloads for this Mac in .build/<runtime>-release, laid
// out as their mirrors are, so tests that install Castro download each once rather than on every run, and extracts
// the pinned Neovim into .build/neovim, which the Neovim tests run as editor servers do.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { TestProject } from "vitest/node";
import { workDir } from "../../build/paths.ts";
import { pinnedNeovim, pinnedNode } from "../../build/runtimes.ts";
import {
	currentPlatform,
	extractedFolder,
	NEOVIM,
	NODE,
	type Runtime,
	type RuntimePin,
	runtimeInstallName,
} from "../../src/setup/runtimes.ts";

declare module "vitest" {
	export interface ProvidedContext {
		/** A file: URL to use as CASTRO_NODE_MIRROR. */
		nodeMirror: string;
		/** A file: URL to use as CASTRO_NEOVIM_MIRROR. */
		neovimMirror: string;
		/** Castro's pinned Neovim, extracted. */
		neovimProgram: string;
	}
}

export default async function setup(project: TestProject): Promise<void> {
	project.provide("nodeMirror", await keepRelease(NODE, pinnedNode()));
	const neovim = pinnedNeovim();
	project.provide("neovimMirror", await keepRelease(NEOVIM, neovim));
	project.provide("neovimProgram", extract(NEOVIM, neovim));
}

/** Downloads the pinned build for this Mac unless it is already kept, and returns its mirror's file: URL. */
async function keepRelease(runtime: Runtime, pin: RuntimePin): Promise<string> {
	const { file, sha256 } = pin.downloads[currentPlatform()];
	const mirror = join(workDir, `${runtime.dir}-release`);
	const path = join(mirror, `v${pin.version}`, file);
	if (!existsSync(path) || hash(readFileSync(path)) !== sha256) {
		const url = `${runtime.defaultMirror}/v${pin.version}/${file}`;
		const response = await fetch(url);
		if (!response.ok) throw new Error(`Could not download ${url} for the tests: HTTP ${response.status}`);
		const data = Buffer.from(await response.arrayBuffer());
		if (hash(data) !== sha256) throw new Error(`${url} does not have the SHA-256 build/${runtime.dir} pins`);
		mkdirSync(join(mirror, `v${pin.version}`), { recursive: true });
		writeFileSync(`${path}.download`, data);
		renameSync(`${path}.download`, path);
	}
	return pathToFileURL(mirror).href;
}

/** Extracts the kept build into .build/<runtime>/<version>-<platform> unless it is there, and returns its program. */
function extract(runtime: Runtime, pin: RuntimePin): string {
	const platform = currentPlatform();
	const target = join(workDir, runtime.dir, runtimeInstallName(pin, platform));
	const program = join(target, runtime.program);
	if (existsSync(program)) return program;
	const { file } = pin.downloads[platform];
	mkdirSync(join(workDir, runtime.dir), { recursive: true });
	const staging = mkdtempSync(join(workDir, runtime.dir, ".extracting-"));
	try {
		const archive = join(workDir, `${runtime.dir}-release`, `v${pin.version}`, file);
		const tar = spawnSync("/usr/bin/tar", ["-xf", archive, "-C", staging], { encoding: "utf8" });
		if (tar.status !== 0) throw new Error(`Could not extract ${archive}: ${tar.stderr}`);
		renameSync(join(staging, extractedFolder(file)), target);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
	return program;
}

const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
