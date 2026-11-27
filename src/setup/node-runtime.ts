// Castro's own Node (ADR-0016): downloaded from nodejs.org, or the mirror in CASTRO_NODE_MIRROR, checked against the
// SHA-256 its Castro build pinned, and kept under ~/.castro/install/node for every version that runs on it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { arch, platform } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { EnvHttpProxyAgent, fetch } from "undici";
import type { NodePin, NodePlatform } from "./castro-package.ts";
import type { InstallLayout } from "./install-layout.ts";

export const DEFAULT_NODE_MIRROR = "https://nodejs.org/dist";

/** The Node build for this Mac; on Apple silicon the native one, even when the caller runs under Rosetta. */
export function currentNodePlatform(): NodePlatform {
	if (platform() !== "darwin") throw new Error("Castro runs on macOS only");
	if (arch() === "arm64") return "darwin-arm64";
	const appleSilicon = spawnSync("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"], { encoding: "utf8" });
	return appleSilicon.stdout?.trim() === "1" ? "darwin-arm64" : "darwin-x64";
}

/** The folder under ~/.castro/install/node holding one Node build. */
export function nodeInstallName(pin: NodePin, nodePlatform: NodePlatform): string {
	return `${pin.version}-${nodePlatform}`;
}

export interface EnsureNodeOptions {
	nodePlatform?: NodePlatform;
	/** Where Node's releases are, laid out like nodejs.org/dist; an https:, http: or file: URL. */
	mirror?: string;
	log?: (line: string) => void;
}

/**
 * Installs the pinned Node unless it already is, and returns its folder's name under layout.nodeDir.
 * The caller holds the install lock.
 */
export async function ensureNode(
	layout: InstallLayout,
	pin: NodePin,
	options: EnsureNodeOptions = {},
): Promise<string> {
	const nodePlatform = options.nodePlatform ?? currentNodePlatform();
	const name = nodeInstallName(pin, nodePlatform);
	const target = join(layout.nodeDir, name);
	if (existsSync(join(target, "bin", "node"))) return name;

	const { file, sha256 } = pin.downloads[nodePlatform];
	const mirror = (options.mirror ?? process.env.CASTRO_NODE_MIRROR ?? DEFAULT_NODE_MIRROR).replace(/\/+$/, "");
	const url = `${mirror}/v${pin.version}/${file}`;
	options.log?.(`Downloading Node ${pin.version} for ${nodePlatform} from ${url}`);

	mkdirSync(layout.stagingDir, { recursive: true });
	const staging = mkdtempSync(join(layout.stagingDir, "node-"));
	try {
		const archive = join(staging, file);
		const actual = await download(url, archive);
		if (actual !== sha256) {
			throw new Error(`${url} has SHA-256 ${actual}, not the ${sha256} this Castro build pinned; it was not installed`);
		}
		const tar = spawnSync("/usr/bin/tar", ["-xf", archive, "-C", staging], { encoding: "utf8" });
		if (tar.status !== 0) throw new Error(`Could not extract ${file}: ${tar.stderr.trim() || tar.error?.message}`);
		const extracted = join(staging, file.replace(/\.tar\.xz$/, ""));
		const version = spawnSync(join(extracted, "bin", "node"), ["--version"], { encoding: "utf8" });
		if (version.stdout?.trim() !== `v${pin.version}`) {
			throw new Error(`The Node in ${file} does not run here: ${version.stderr?.trim() || version.error?.message}`);
		}
		mkdirSync(layout.nodeDir, { recursive: true });
		renameSync(extracted, target);
		return name;
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

/** Saves url to path and returns its SHA-256 in hex. */
async function download(url: string, path: string): Promise<string> {
	const hash = createHash("sha256");
	const hashing = new Transform({
		transform(chunk: Buffer, _encoding, done) {
			hash.update(chunk);
			done(null, chunk);
		},
	});
	await pipeline(await openDownload(url), hashing, createWriteStream(path));
	return hash.digest("hex");
}

async function openDownload(url: string): Promise<Readable> {
	if (url.startsWith("file:")) return createReadStream(fileURLToPath(url));
	// HTTP_PROXY, HTTPS_PROXY and NO_PROXY, as pi's own requests use them.
	const response = await fetch(url, { dispatcher: new EnvHttpProxyAgent() });
	if (!response.ok || !response.body) throw new Error(`Could not download ${url}: HTTP ${response.status}`);
	return Readable.fromWeb(response.body);
}
