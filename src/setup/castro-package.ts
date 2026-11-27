// What a built Castro package records about itself in its package.json, for installing it (ADR-0016).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Node's macOS builds, as nodejs.org names them. */
export type NodePlatform = "darwin-arm64" | "darwin-x64";

export const NODE_PLATFORMS: readonly NodePlatform[] = ["darwin-arm64", "darwin-x64"];

/** The exact Node a Castro build was tested on, with the SHA-256 of each of its macOS downloads. */
export interface NodePin {
	version: string;
	downloads: Record<NodePlatform, { file: string; sha256: string }>;
}

/** A built Castro package, as `npm run build` lays it out in dist/castro. */
export interface CastroPackage {
	dir: string;
	/** Castro's version from its package.json, such as 0.1.0. */
	version: string;
	/** What identifies this build among installed versions, such as 0.1.0+3306900. */
	build: string;
	node: NodePin;
}

/** A build id names a folder and is read by the launcher's shell, so it keeps to the characters versions use. */
export const BUILD_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;

export function readCastroPackage(dir: string): CastroPackage {
	const manifestPath = join(dir, "package.json");
	let manifest: { name?: unknown; version?: unknown; castro?: { build?: unknown; node?: unknown } };
	try {
		manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch (error) {
		throw new Error(`${dir} is not a built Castro package: ${(error as Error).message}`);
	}
	const { version, castro } = manifest;
	if (manifest.name !== "castro" || typeof version !== "string" || !castro) {
		throw new Error(`${dir} is not a built Castro package; build one with npm run build`);
	}
	const { build, node } = castro;
	if (typeof build !== "string" || !BUILD_ID_PATTERN.test(build)) {
		throw new Error(`${manifestPath} has no valid castro.build`);
	}
	if (!isNodePin(node)) throw new Error(`${manifestPath} has no valid castro.node`);
	if (!existsSync(join(dir, "bin", "castro.js"))) throw new Error(`${dir} has no bin/castro.js`);
	return { dir, version, build, node };
}

export function isNodePin(value: unknown): value is NodePin {
	if (typeof value !== "object" || value === null) return false;
	const { version, downloads } = value as Partial<NodePin>;
	if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return false;
	if (typeof downloads !== "object" || downloads === null) return false;
	return NODE_PLATFORMS.every((platform) => {
		const download = downloads[platform];
		return (
			typeof download?.file === "string" &&
			download.file === `node-v${version}-${platform}.tar.xz` &&
			typeof download.sha256 === "string" &&
			/^[0-9a-f]{64}$/.test(download.sha256)
		);
	});
}
