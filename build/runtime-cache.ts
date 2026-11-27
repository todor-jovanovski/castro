// Keeps the pinned runtimes' downloads for this Mac in .build/<runtime>-release, laid out as their mirrors are, and
// extracts them into .build/<runtime>, for the tests and for the scripts that run Castro's Neovim on the repository.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	currentPlatform,
	extractedFolder,
	NEOVIM,
	NODE,
	type Runtime,
	type RuntimePin,
	runtimeInstallName,
} from "../src/setup/runtimes.ts";
import { workDir } from "./paths.ts";
import { pinnedNeovim, pinnedNode } from "./runtimes.ts";

/** Castro's pinned Neovim, downloaded and extracted unless it already is. */
export async function castroNeovim(): Promise<string> {
	const pin = pinnedNeovim();
	await keepRelease(NEOVIM, pin);
	return extractRuntime(NEOVIM, pin);
}

/** Castro's pinned Node, downloaded and extracted unless it already is. */
export async function castroNode(): Promise<string> {
	const pin = pinnedNode();
	await keepRelease(NODE, pin);
	return extractRuntime(NODE, pin);
}

/** Downloads the pinned build for this Mac unless it is already kept, and returns its mirror's file: URL. */
export async function keepRelease(runtime: Runtime, pin: RuntimePin): Promise<string> {
	const { file, sha256 } = pin.downloads[currentPlatform()];
	const mirror = join(workDir, `${runtime.dir}-release`);
	const path = join(mirror, `v${pin.version}`, file);
	if (!existsSync(path) || hash(readFileSync(path)) !== sha256) {
		const url = `${runtime.defaultMirror}/v${pin.version}/${file}`;
		const response = await fetch(url);
		if (!response.ok) throw new Error(`Could not download ${url}: HTTP ${response.status}`);
		const data = Buffer.from(await response.arrayBuffer());
		if (hash(data) !== sha256) throw new Error(`${url} does not have the SHA-256 build/${runtime.dir} pins`);
		mkdirSync(join(mirror, `v${pin.version}`), { recursive: true });
		writeFileSync(`${path}.download`, data);
		renameSync(`${path}.download`, path);
	}
	return pathToFileURL(mirror).href;
}

/** Extracts the build keepRelease kept into .build/<runtime>/<version>-<platform> unless it is there, and returns its program. */
export function extractRuntime(runtime: Runtime, pin: RuntimePin): string {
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
