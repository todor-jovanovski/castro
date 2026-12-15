// npm run lock-tools: writes nvim/castro-tools-lock.json (ADR-0018) with
//   - every tool in build/tool-sources.ts at its newest release, or the release it names, each file it downloads with its SHA-256 for both
//     Macs, a Mac the newest release has no build for taking the newest that has one, and npm tools with the lockfile
//     npm writes for them
//   - every Tree-sitter parser the pinned nvim-treesitter knows by revision, with the SHA-256 of its source archive
//   - the files plugins would download for themselves, at the release their pinned revision is tagged as
//   - the newest mason registry release, for the language servers you add
// Files whose URL is unchanged keep their recorded hash, so a run downloads only what changed. GitHub's own digests
// stand for its release assets, and PyPI's for its wheels; everything else is downloaded and hashed here. Run npm run lock-plugins first, since
// parsers and plugin files follow the plugin lockfile.
// npm run lock-tools -- <tool>... locks only the tools named, at their newest release, and keeps the rest as they are,
// as when a tool is added. npm run lock-tools -- --tools locks every tool and the mason registry, and -- --plugins
// the parsers and plugin files, which follow the plugin lockfile; each keeps the rest, so the upgrade job moves the
// tools and the plugins in upgrades of their own (ADR-0021).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pluginLockfile } from "../src/editor/plugins.ts";
import { npmCli, npmManifest } from "../src/editor/tools/install.ts";
import {
	type ArchiveTool,
	type GoTool,
	type LockedParser,
	type LockedTool,
	type NpmTool,
	type PinnedFile,
	type PluginFile,
	type ToolLockfile,
	toolLockfilePath,
} from "../src/editor/tools/lockfile.ts";
import { download, PLATFORMS, type Platform } from "../src/setup/runtimes.ts";
import { repoDir, workDir } from "./paths.ts";
import { castroNeovim, castroNode } from "./runtime-cache.ts";
import { PLUGIN_FILE_SOURCES, TOOL_SOURCES, type ToolSource } from "./tool-sources.ts";

const previous = readPrevious();
const knownHashes = new Map<string, string>();
for (const file of previousFiles(previous)) knownHashes.set(file.url, file.sha256);

const args = process.argv.slice(2);
const part = args.includes("--tools") ? "tools" : args.includes("--plugins") ? "plugins" : "all";
const only = args.filter((arg) => !arg.startsWith("--"));
const unknown = only.filter((name) => !(name in TOOL_SOURCES));
if (unknown.length > 0) throw new Error(`build/tool-sources.ts has no ${unknown.join(", ")}`);
if ((only.length > 0 || part !== "all") && !previous) {
	throw new Error("There is no tool lockfile to lock part of");
}

const node = await castroNode();
const pluginRevisions = (
	JSON.parse(readFileSync(pluginLockfile(repoDir), "utf8")) as {
		plugins: Record<string, { rev: string; src: string }>;
	}
).plugins;
const lockfile: ToolLockfile =
	previous && (only.length > 0 || part === "plugins")
		? {
				...previous,
				tools: part === "plugins" ? previous.tools : await lockTools(),
				...(part === "plugins" ? { parsers: await lockParsers(), pluginFiles: await lockPluginFiles() } : {}),
			}
		: previous && part === "tools"
			? { ...previous, registry: await lockRegistry(), tools: await lockTools() }
			: {
					registry: await lockRegistry(),
					tools: await lockTools(),
					parsers: await lockParsers(),
					pluginFiles: await lockPluginFiles(),
				};
writeFileSync(toolLockfilePath(repoDir), `${JSON.stringify(lockfile, null, "\t")}\n`);
console.log("nvim/castro-tools-lock.json is up to date; git diff shows what changed.");

/** Every tool, or only those named, keeping the rest as they are. */
async function lockTools(): Promise<Record<string, LockedTool>> {
	const tools: Record<string, LockedTool> = {};
	for (const [name, source] of Object.entries(TOOL_SOURCES)) {
		const kept = previous?.tools[name];
		tools[name] = only.length > 0 && !only.includes(name) && kept ? kept : await lockTool(name, source);
		console.log(`${name} ${tools[name].version}`);
	}
	return tools;
}

function readPrevious(): ToolLockfile | undefined {
	const path = toolLockfilePath(repoDir);
	return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ToolLockfile) : undefined;
}

function* previousFiles(lockfile: ToolLockfile | undefined): Generator<PinnedFile> {
	if (!lockfile) return;
	yield lockfile.registry;
	for (const tool of Object.values(lockfile.tools)) {
		if (tool.source === "archive") yield* Object.values(tool.files);
	}
	yield* Object.values(lockfile.parsers);
	for (const entry of Object.values(lockfile.pluginFiles)) yield* Object.values(entry.files);
}

async function lockTool(name: string, source: ToolSource): Promise<LockedTool> {
	if (source.kind === "npm") return lockNpm(name, source.package, source.commands);
	if (source.kind === "chrome-for-testing") return lockChromeForTesting(source.roots, source.commands);
	if (source.kind === "pypi") return lockPyPI(source.package, source.commands);
	if (source.kind === "go") return lockGo(source.module, source.package, source.commands);
	if (source.kind === "github") {
		const latest = await githubRelease(source.repository, source.release ? `tags/${source.release}` : "latest");
		const version = (release: GitHubRelease) => release.tag_name.replace(/^v/, "");
		const tagged = (text: string, release: GitHubRelease) => text.replaceAll("{tag}", release.tag_name);
		let earlier: GitHubRelease[] | undefined;
		const files = {} as ArchiveTool["files"];
		for (const platform of PLATFORMS) {
			const { name: asset, root, ...rest } = source.assets[platform];
			const has = (release: GitHubRelease) => release.assets.some((each) => each.name === tagged(asset, release));
			let release = latest;
			if (!has(latest)) {
				earlier ??= await githubReleases(source.repository);
				release = earlier.find(has) ?? latest;
			}
			files[platform] = {
				...releaseAsset(release, tagged(asset, release)),
				...rest,
				root: tagged(root, release),
				...(release === latest ? {} : { version: version(release) }),
			};
		}
		return {
			source: "archive",
			version: version(latest),
			commands: source.commands,
			files,
			...(source.overlay ? { overlay: source.overlay } : {}),
		};
	}
	const versions = (await getJson(`https://api.nuget.org/v3-flatcontainer/${source.id}/index.json`)) as {
		versions: string[];
	};
	const version = versions.versions.at(-1);
	if (!version) throw new Error(`NuGet lists no version of ${source.id}`);
	const files = {} as ArchiveTool["files"];
	for (const platform of PLATFORMS) {
		const { id, root } = source.packages[platform];
		const url = `https://api.nuget.org/v3-flatcontainer/${id}/${version}/${id}.${version}.nupkg`;
		files[platform] = { url, sha256: await hashOf(url), format: "zip", root };
	}
	return { source: "archive", version, commands: source.commands, files };
}

/** Chrome for Testing's newest Stable release, whose archives Google publishes without hashes, so they are hashed here. */
async function lockChromeForTesting(
	roots: Record<Platform, string>,
	commands: ArchiveTool["commands"],
): Promise<ArchiveTool> {
	const releases = (await getJson(
		"https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json",
	)) as {
		channels: { Stable: { version: string; downloads: { chrome: { platform: string; url: string }[] } } };
	};
	const stable = releases.channels.Stable;
	// The names Chrome for Testing gives each Mac.
	const names: Record<Platform, string> = { "darwin-arm64": "mac-arm64", "darwin-x64": "mac-x64" };
	const files = {} as ArchiveTool["files"];
	for (const platform of PLATFORMS) {
		const url = stable.downloads.chrome.find((each) => each.platform === names[platform])?.url;
		if (!url) throw new Error(`Chrome for Testing ${stable.version} has no build for ${platform}`);
		files[platform] = { url, sha256: await hashOf(url), format: "zip", root: roots[platform] };
	}
	return { source: "archive", version: stable.version, commands, files };
}

/** A pure Python package's newest wheel on PyPI, with the SHA-256 PyPI records for it, the same file for every Mac. */
async function lockPyPI(pkg: string, commands: ArchiveTool["commands"]): Promise<ArchiveTool> {
	const release = (await getJson(`https://pypi.org/pypi/${pkg}/json`)) as {
		info: { version: string };
		urls: { filename: string; url: string; digests: { sha256: string } }[];
	};
	const wheel = release.urls.find((file) => file.filename.endsWith("-none-any.whl"));
	if (!wheel) throw new Error(`${pkg} ${release.info.version} has no pure Python wheel on PyPI`);
	const file = { url: wheel.url, sha256: wheel.digests.sha256, format: "zip" as const, root: "." };
	return {
		source: "archive",
		version: release.info.version,
		commands,
		files: Object.fromEntries(PLATFORMS.map((platform) => [platform, file])) as ArchiveTool["files"],
	};
}

/** A Go program at its module's newest version, as Go's proxy names it; go checks the module's hash as it builds it. */
async function lockGo(module: string, pkg: string, commands: GoTool["commands"]): Promise<GoTool> {
	const latest = (await getJson(`https://proxy.golang.org/${module}/@latest`)) as { Version: string };
	return { source: "go", version: latest.Version.replace(/^v/, ""), package: pkg, commands };
}

/** An npm tool at its newest version, with the lockfile Castro's own npm writes for it. */
async function lockNpm(name: string, pkg: string, commands: NpmTool["commands"]): Promise<NpmTool> {
	const view = spawnSync(node, [npmCli(node), "view", pkg, "version"], { encoding: "utf8" });
	const version = view.stdout.trim();
	if (view.status !== 0 || !version) throw new Error(`Could not find ${pkg}'s newest version:\n${view.stderr}`);
	const kept = previous?.tools[name];
	if (kept?.source === "npm" && kept.version === version) return { ...kept, commands };
	const dir = mkdtempSync(join(workDir, "lock-tools-"));
	try {
		writeFileSync(join(dir, "package.json"), JSON.stringify(npmManifest(pkg, version)));
		const install = spawnSync(
			node,
			[npmCli(node), "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
			{ cwd: dir, encoding: "utf8" },
		);
		if (install.status !== 0) throw new Error(`Could not lock ${pkg} ${version}:\n${install.stderr}`);
		const packageLock = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"));
		return { source: "npm", version, package: pkg, commands, packageLock };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function lockRegistry(): Promise<ToolLockfile["registry"]> {
	const release = await githubRelease("mason-org/mason-registry", "latest");
	return { tag: release.tag_name, ...releaseAsset(release, "registry.json.zip") };
}

/** Every parser the pinned nvim-treesitter installs from a pinned revision. */
async function lockParsers(): Promise<Record<string, LockedParser>> {
	const checkout = join(workDir, "nvim-lock-plugins", "nvim", "site", "pack", "core", "opt", "nvim-treesitter");
	const revision = pluginRevisions["nvim-treesitter"]?.rev;
	const head = spawnSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim();
	if (!revision || head !== revision) {
		throw new Error("The nvim-treesitter in .build/nvim-lock-plugins is not the locked one; run npm run lock-plugins");
	}
	const script = join(workDir, "lock-tools-parsers.lua");
	writeFileSync(
		script,
		`local parsers = dofile(_G.arg[1])
local pinned = {}
for lang, parser in pairs(parsers) do
  local info = parser.install_info
  if info and info.url and info.revision then pinned[lang] = { url = info.url, revision = info.revision } end
end
io.stdout:write(vim.json.encode(pinned))
`,
	);
	const list = spawnSync(
		await castroNeovim(),
		["--clean", "--headless", "-l", script, join(checkout, "lua", "nvim-treesitter", "parsers.lua")],
		{ encoding: "utf8", maxBuffer: 1 << 26 },
	);
	rmSync(script, { force: true });
	if (list.status !== 0) throw new Error(`Could not read nvim-treesitter's parsers:\n${list.stderr}`);
	const pinned = JSON.parse(list.stdout) as Record<string, { url: string; revision: string }>;
	const langs = Object.keys(pinned).sort();
	const parsers: Record<string, LockedParser> = {};
	await inBatches(langs, 8, async (lang) => {
		const { url: repository, revision } = pinned[lang] as { url: string; revision: string };
		const url = `${repository.replace(/\.git$/, "")}/archive/${revision}.tar.gz`;
		parsers[lang] = { url, revision, sha256: await hashOf(url) };
	});
	console.log(`${langs.length} parsers`);
	return Object.fromEntries(langs.map((lang) => [lang, parsers[lang] as LockedParser]));
}

async function lockPluginFiles(): Promise<Record<string, PluginFile>> {
	const pluginFiles: Record<string, PluginFile> = {};
	for (const [plugin, source] of Object.entries(PLUGIN_FILE_SOURCES)) {
		const revision = pluginRevisions[plugin]?.rev;
		if (!revision) throw new Error(`The plugin lockfile has no ${plugin}`);
		const tag = taggedAs(source.repository, revision);
		const release = await githubRelease(source.repository, `tags/${tag}`);
		const files = {} as PluginFile["files"];
		for (const platform of PLATFORMS) files[platform] = releaseAsset(release, source.assets[platform as Platform]);
		pluginFiles[plugin] = { path: source.path, files };
	}
	return pluginFiles;
}

/** The release tag a repository's commit is, since a plugin's own files are published per release. */
function taggedAs(repository: string, revision: string): string {
	const tags = spawnSync("git", ["ls-remote", "--tags", `https://github.com/${repository}`], { encoding: "utf8" });
	for (const line of tags.stdout.split("\n")) {
		const [sha, ref] = line.split("\t");
		if (sha === revision && ref) return ref.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, "");
	}
	throw new Error(`${repository}'s locked revision ${revision} is no release tag; lock it at one`);
}

interface GitHubRelease {
	tag_name: string;
	assets: { name: string; digest: string | null; browser_download_url: string }[];
}

async function githubRelease(repository: string, which: string): Promise<GitHubRelease> {
	return (await getJson(
		`https://api.github.com/repos/${repository}/releases/${which}`,
		githubHeaders(),
	)) as GitHubRelease;
}

/** A repository's published releases, newest first, without drafts and prereleases. */
async function githubReleases(repository: string): Promise<GitHubRelease[]> {
	const releases = (await getJson(
		`https://api.github.com/repos/${repository}/releases?per_page=30`,
		githubHeaders(),
	)) as (GitHubRelease & { draft: boolean; prerelease: boolean })[];
	return releases.filter((release) => !release.draft && !release.prerelease);
}

/** A release asset with the SHA-256 GitHub recorded when it was uploaded. */
function releaseAsset(release: GitHubRelease, name: string): PinnedFile {
	const asset = release.assets.find((candidate) => candidate.name === name);
	const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
	if (!asset || !sha256) throw new Error(`Release ${release.tag_name} has no ${name} with a SHA-256 digest`);
	return { url: asset.browser_download_url, sha256 };
}

function githubHeaders(): Record<string, string> {
	const token = process.env.GITHUB_TOKEN;
	return { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
	const response = await fetch(url, { headers });
	if (!response.ok) throw new Error(`Could not read ${url}: HTTP ${response.status}`);
	return response.json();
}

/** The SHA-256 of a file, recorded earlier for the same URL or downloaded and hashed now. */
async function hashOf(url: string): Promise<string> {
	const known = knownHashes.get(url);
	if (known) return known;
	const dir = mkdtempSync(join(workDir, "lock-tools-"));
	try {
		return await download(url, join(dir, "file"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function inBatches<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
	const queue = [...items];
	await Promise.all(
		Array.from({ length: size }, async () => {
			for (let item = queue.shift(); item !== undefined; item = queue.shift()) await fn(item);
		}),
	);
}
