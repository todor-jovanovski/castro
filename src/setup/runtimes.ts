// The programs every Castro build pins and runs by full path, never from the PATH: its own Node (ADR-0016), and the
// ripgrep and fd pi searches with. Each is downloaded from its project's releases, or the mirror in its environment
// variable, checked against the SHA-256 its Castro build pinned, and kept under ~/.castro/install for every version
// that runs it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { arch, platform } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { EnvHttpProxyAgent, fetch } from "undici";

/** The Macs Castro runs on, named as Node names its builds. */
export type Platform = "darwin-arm64" | "darwin-x64";

export const PLATFORMS: readonly Platform[] = ["darwin-arm64", "darwin-x64"];

/** One exact version of a runtime, with the SHA-256 of each of its macOS downloads. */
export interface RuntimePin {
	version: string;
	downloads: Record<Platform, { file: string; sha256: string }>;
}

export interface Runtime {
	/** As people know it, for messages. */
	name: string;
	/** Its folder under ~/.castro/install, the link to it in each installed version, and its pin in the package.json. */
	dir: "node" | "ripgrep" | "fd";
	defaultMirror: string;
	mirrorVariable: string;
	/** The tag of a version's release, which names the folder of its files in a mirror. */
	tag(version: string): string;
	/** Its release's file for a platform; the archive holds one folder named like it without its extension. */
	file(version: string, platform: Platform): string;
	/** Its program, relative to that folder. */
	program: string;
	/** What the first line its program prints for --version begins with, which its commit may follow. */
	versionLine(version: string): string;
}

export const NODE: Runtime = {
	name: "Node",
	dir: "node",
	defaultMirror: "https://nodejs.org/dist",
	mirrorVariable: "CASTRO_NODE_MIRROR",
	tag: (version) => `v${version}`,
	file: (version, platform) => `node-v${version}-${platform}.tar.xz`,
	program: join("bin", "node"),
	versionLine: (version) => `v${version}`,
};

/** How ripgrep and fd name a Mac in their releases' files. */
const rustTarget = (platform: Platform) => `${platform === "darwin-arm64" ? "aarch64" : "x86_64"}-apple-darwin`;

export const RIPGREP: Runtime = {
	name: "ripgrep",
	dir: "ripgrep",
	defaultMirror: "https://github.com/BurntSushi/ripgrep/releases/download",
	mirrorVariable: "CASTRO_RIPGREP_MIRROR",
	tag: (version) => version,
	file: (version, platform) => `ripgrep-${version}-${rustTarget(platform)}.tar.gz`,
	program: "rg",
	versionLine: (version) => `ripgrep ${version}`,
};

export const FD: Runtime = {
	name: "fd",
	dir: "fd",
	defaultMirror: "https://github.com/sharkdp/fd/releases/download",
	mirrorVariable: "CASTRO_FD_MIRROR",
	tag: (version) => `v${version}`,
	file: (version, platform) => `fd-v${version}-${rustTarget(platform)}.tar.gz`,
	program: "fd",
	versionLine: (version) => `fd ${version}`,
};

export const RUNTIMES: readonly Runtime[] = [NODE, RIPGREP, FD];

/** Whether a value is a pin of this runtime, with each platform's file named as its releases name it. */
export function isRuntimePin(runtime: Runtime, value: unknown): value is RuntimePin {
	if (typeof value !== "object" || value === null) return false;
	const { version, downloads } = value as Partial<RuntimePin>;
	if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return false;
	if (typeof downloads !== "object" || downloads === null) return false;
	return PLATFORMS.every((platform) => {
		const download = downloads[platform];
		return (
			download?.file === runtime.file(version, platform) &&
			typeof download.sha256 === "string" &&
			/^[0-9a-f]{64}$/.test(download.sha256)
		);
	});
}

/** The build for this Mac; on Apple silicon the native one, even when the caller runs under Rosetta. */
export function currentPlatform(): Platform {
	if (platform() !== "darwin") throw new Error("Castro runs on macOS only");
	if (arch() === "arm64") return "darwin-arm64";
	const appleSilicon = spawnSync("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"], { encoding: "utf8" });
	return appleSilicon.stdout?.trim() === "1" ? "darwin-arm64" : "darwin-x64";
}

/** The folder under ~/.castro/install/<runtime> holding one build of it. */
export function runtimeInstallName(pin: RuntimePin, platform: Platform): string {
	return `${pin.version}-${platform}`;
}

/** The folder an archive of this runtime extracts to. */
export function extractedFolder(file: string): string {
	return file.replace(/\.tar\.(xz|gz)$/, "");
}

export interface EnsureRuntimeOptions {
	platform?: Platform;
	/** Where the runtime's releases are, laid out as <mirror>/<tag>/<file>; an https:, http: or file: URL. */
	mirror?: string;
	log?: (line: string) => void;
	/** How long to wait before each try again of a download that failed on the way; RETRY_DELAYS_MS unless a test says. */
	retryDelaysMs?: readonly number[];
}

/**
 * Installs the pinned build of a runtime into dir/<version>-<platform> unless it already is, and returns that name.
 * It is extracted in staging and moved into place once it runs, so dir only ever holds complete builds.
 * The caller holds the install lock.
 */
export async function ensureRuntime(
	runtime: Runtime,
	pin: RuntimePin,
	dir: string,
	stagingDir: string,
	options: EnsureRuntimeOptions = {},
): Promise<string> {
	const platform = options.platform ?? currentPlatform();
	const name = runtimeInstallName(pin, platform);
	const target = join(dir, name);
	if (existsSync(join(target, runtime.program))) return name;

	mkdirSync(stagingDir, { recursive: true });
	const staging = mkdtempSync(join(stagingDir, `${runtime.dir}-`));
	try {
		const build = { version: pin.version, platform, ...pin.downloads[platform] };
		const extracted = await fetchRuntime(runtime, build, staging, options);
		mkdirSync(dir, { recursive: true });
		renameSync(extracted, target);
		return name;
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

/** One build of a runtime, for one platform, with the SHA-256 of its download. */
export interface RuntimeBuild {
	version: string;
	platform: Platform;
	file: string;
	sha256: string;
}

/**
 * Downloads a build of a runtime into folder/mirror, laid out as its mirrors are, checks it against its SHA-256,
 * extracts it into folder and checks that it runs here, then returns the folder it extracted to.
 */
export async function fetchRuntime(
	runtime: Runtime,
	build: RuntimeBuild,
	folder: string,
	options: Pick<EnsureRuntimeOptions, "mirror" | "log" | "retryDelaysMs"> = {},
): Promise<string> {
	const { version, platform, file, sha256 } = build;
	const mirror = (options.mirror ?? process.env[runtime.mirrorVariable] ?? runtime.defaultMirror).replace(/\/+$/, "");
	const url = `${mirror}/${runtime.tag(version)}/${file}`;
	// install.sh, and castro update as it has a release install itself, give the installer the Node they have just
	// downloaded, from a file: mirror.
	options.log?.(
		url.startsWith("file:")
			? `Installing ${runtime.name} ${version} for ${platform} from ${fileURLToPath(url)}`
			: `Downloading ${runtime.name} ${version} for ${platform} from ${url}`,
	);
	const archive = join(folder, "mirror", runtime.tag(version), file);
	mkdirSync(dirname(archive), { recursive: true });
	await downloadVerified(url, archive, sha256, options.retryDelaysMs);
	const tar = spawnSync("/usr/bin/tar", ["-xf", archive, "-C", folder], { encoding: "utf8" });
	if (tar.status !== 0) throw new Error(`Could not extract ${file}: ${tar.stderr.trim() || tar.error?.message}`);
	const extracted = join(folder, extractedFolder(file));
	const reported = spawnSync(join(extracted, runtime.program), ["--version"], { encoding: "utf8" });
	const line = reported.stdout?.split("\n")[0]?.trim() ?? "";
	if (line !== runtime.versionLine(version) && !line.startsWith(`${runtime.versionLine(version)} `)) {
		throw new Error(
			`The ${runtime.name} in ${file} does not run here: ${reported.stderr?.trim() || reported.error?.message}`,
		);
	}
	return extracted;
}

/** Saves url to path, and fails, leaving no file, unless it has the expected SHA-256. */
async function downloadVerified(
	url: string,
	path: string,
	sha256: string,
	retryDelaysMs: readonly number[] = RETRY_DELAYS_MS,
): Promise<void> {
	const actual = await download(url, path, retryDelaysMs);
	if (actual === sha256) return;
	rmSync(path, { force: true });
	throw new Error(`${url} has SHA-256 ${actual}, not the ${sha256} this Castro build pinned; it was not installed`);
}

/**
 * How long to wait before each try again of a request that failed on the way, as when a connection dropped or a server
 * answered with an error of its own: four tries in all, as install.sh's curl makes.
 */
export const RETRY_DELAYS_MS: readonly number[] = [1000, 3000, 10_000];

/**
 * How long a connection may take to open before the try fails: undici's own 10 seconds gave up on GitHub while a CI
 * runner's network stalled for half a minute, where curl waits minutes.
 */
const CONNECT_TIMEOUT_MS = 30_000;

/**
 * What Castro's downloads and release lookups go through: the proxies HTTP_PROXY, HTTPS_PROXY and NO_PROXY name, as pi's
 * own requests use them, and patience with a connection slow to open.
 */
export function downloadDispatcher(): EnvHttpProxyAgent {
	return new EnvHttpProxyAgent({ connect: { timeout: CONNECT_TIMEOUT_MS } });
}

/** A failure that trying again may get past: the connection, or the server's own error. */
export class TransientError extends Error {}

/** Does work, and again after each delay while it fails in a way that may pass. */
export async function withRetries<T>(
	work: () => Promise<T>,
	delaysMs: readonly number[] = RETRY_DELAYS_MS,
): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await work();
		} catch (error) {
			const delay = delaysMs[attempt];
			if (!(error instanceof TransientError) || delay === undefined) throw error;
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}
}

/** Whether an HTTP status says the server failed or is busy for now, rather than that the request is wrong. */
export function transientStatus(status: number): boolean {
	return status >= 500 || status === 408 || status === 429;
}

/** Saves url to path and returns its SHA-256 in hex, trying again while it fails in a way that may pass. */
export async function download(
	url: string,
	path: string,
	retryDelaysMs: readonly number[] = RETRY_DELAYS_MS,
): Promise<string> {
	return withRetries(() => downloadOnce(url, path), retryDelaysMs);
}

async function downloadOnce(url: string, path: string): Promise<string> {
	const hash = createHash("sha256");
	const hashing = new Transform({
		transform(chunk: Buffer, _encoding, done) {
			hash.update(chunk);
			done(null, chunk);
		},
	});
	const source = await openDownload(url);
	const file = createWriteStream(path);
	// A connection that drops on the way may hold on the next try; a file that cannot be written will not. Whichever
	// fails first failed: pipeline then ends the other with the same error.
	let failed: "connection" | "file" | undefined;
	source.once("error", () => {
		failed ??= "connection";
	});
	file.once("error", () => {
		failed ??= "file";
	});
	try {
		await pipeline(source, hashing, file);
	} catch (error) {
		if (failed === "connection" && !url.startsWith("file:")) {
			throw new TransientError(`Could not download ${url}: ${reason(error)}`);
		}
		throw error;
	}
	return hash.digest("hex");
}

/** What failed, with the cause a failed fetch hides behind "fetch failed". */
export function reason(error: unknown): string {
	const { message, cause } = error as Error & { cause?: unknown };
	if (error instanceof Error && error.name === "TimeoutError") return "it did not answer in time";
	const detail = cause instanceof Error ? cause.message : undefined;
	return detail && detail !== message ? `${message} (${detail})` : message;
}

async function openDownload(url: string): Promise<Readable> {
	if (url.startsWith("file:")) return createReadStream(fileURLToPath(url));
	const response = await fetch(url, { dispatcher: downloadDispatcher() }).catch((error: unknown) => {
		throw new TransientError(`Could not download ${url}: ${reason(error)}`);
	});
	if (!response.ok || !response.body) {
		const message = `Could not download ${url}: HTTP ${response.status}`;
		throw transientStatus(response.status) ? new TransientError(message) : new Error(message);
	}
	return Readable.fromWeb(response.body);
}
