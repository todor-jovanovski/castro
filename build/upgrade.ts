// npm run upgrade -- <component> [--summary <file>]: moves one thing Castro pins, or CI tests with, to its newest
// version (ADR-0021), leaving the change in the checkout. The upgrade workflow writes its title, description and
// whether it waits for you, or that it is at its newest version, into the summary file, and build/propose-upgrade.ts
// proposes it as a pull request, or closes the one left open.
//   pi            pi's newest release: its build script, installer lockfile and license at its tag, the packages
//                 Castro shares with it at pi's versions, and whether Castro's patch still applies (ADR-0014)
//   node          the newest Node of the major version Castro runs on (ADR-0016)
//   node-major    the newest Node LTS of a newer major version, which waits for you
//   neovim        the newest patch release of the Neovim minor version Castro runs (ADR-0017)
//   neovim-minor  a newer minor version of Neovim, which waits for you
//   plugins       the newest Neovim plugins the plugin list allows, with their parsers and files (ADR-0018)
//   tools         the newest release of every tool Castro configures, and mason's registry (ADR-0018)
//   herdr         the newest herdr, which CI tests with
//   dotnet        the newest .NET SDK of the major version CI tests the C# fixture with
//   dotnet-major  the newest .NET SDK of a newer major version, which waits for you
// It reads GitHub's releases through the redirect from releases/latest and their files, which no API limit counts,
// and the API only where lock-tools and pin-neovim need it, with the token in GITHUB_TOKEN.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyPatch, createTwoFilesPatch } from "diff";
import { compareVersions, parseVersion } from "../src/setup/versions.ts";
import { CI_TOOLS, type CiTools, herdrFile, readCiTools } from "./ci-tools.ts";
import { repoDir } from "./paths.ts";
import { pinnedNeovim, pinnedNodeVersion } from "./runtimes.ts";

const COMPONENTS = [
	"pi",
	"node",
	"node-major",
	"neovim",
	"neovim-minor",
	"plugins",
	"tools",
	"herdr",
	"dotnet",
	"dotnet-major",
] as const;
type Component = (typeof COMPONENTS)[number];

interface Upgrade {
	title: string;
	body: string;
	/** Whether it waits for you rather than merging once CI passes. */
	waits: boolean;
}

const WAITS =
	"This upgrade waits for you: it does not merge on its own, since what it changes reaches beyond what the tests cover.";

const [component, summaryFlag, summaryFile] = process.argv.slice(2) as [Component | undefined, ...string[]];
if (
	!component ||
	!COMPONENTS.includes(component) ||
	(summaryFlag !== undefined && (summaryFlag !== "--summary" || !summaryFile))
) {
	console.error(`Usage: npm run upgrade -- <${COMPONENTS.join("|")}> [--summary <file>]`);
	process.exit(2);
}
const upgrade = await apply(component);
console.log(upgrade ? upgrade.title : `${component} is at its newest version.`);
if (summaryFile) {
	const summary = upgrade ? { component, ...upgrade } : { component, upToDate: true };
	writeFileSync(summaryFile, `${JSON.stringify(summary, null, "\t")}\n`);
}

function apply(which: Component): Promise<Upgrade | undefined> {
	switch (which) {
		case "pi":
			return upgradePi();
		case "node":
			return upgradeNode(false);
		case "node-major":
			return upgradeNode(true);
		case "neovim":
			return upgradeNeovim(false);
		case "neovim-minor":
			return upgradeNeovim(true);
		case "plugins":
			return upgradeLockfiles("plugins");
		case "tools":
			return upgradeLockfiles("tools");
		case "herdr":
			return upgradeHerdr();
		case "dotnet":
			return upgradeDotnet(false);
		case "dotnet-major":
			return upgradeDotnet(true);
	}
}

async function upgradePi(): Promise<Upgrade | undefined> {
	const manifestPath = join(repoDir, "package.json");
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { dependencies: Record<string, string> };
	const current = manifest.dependencies["@earendil-works/pi-coding-agent"];
	if (!current) throw new Error("package.json does not depend on @earendil-works/pi-coding-agent");
	const latest = (
		(await getJson("https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest")) as {
			version: string;
		}
	).version;
	if (compareVersions(latest, current) <= 0) return undefined;

	const raw = `https://raw.githubusercontent.com/earendil-works/pi/v${latest}`;
	const from = join(repoDir, "build", "pi", current);
	const to = join(repoDir, "build", "pi", latest);
	mkdirSync(join(to, "install-lock"), { recursive: true });
	const files: [string, string][] = [
		["scripts/build-coding-agent-bundle.mjs", "build-coding-agent-bundle.mjs"],
		["packages/coding-agent/install-lock/package.json", "install-lock/package.json"],
		["packages/coding-agent/install-lock/package-lock.json", "install-lock/package-lock.json"],
		["LICENSE", "LICENSE"],
	];
	for (const [source, target] of files) writeFileSync(join(to, target), await getText(`${raw}/${source}`));
	cpSync(join(from, "castro.patch"), join(to, "castro.patch"));
	const oldScript = readFileSync(join(from, "build-coding-agent-bundle.mjs"), "utf8");
	const newScript = readFileSync(join(to, "build-coding-agent-bundle.mjs"), "utf8");
	const patchApplies = applyPatch(newScript, readFileSync(join(to, "castro.patch"), "utf8")) !== false;
	rmSync(from, { recursive: true, force: true });

	// Castro's copy of a package it shares with pi must be pi's version (build/castro-build-hooks.ts).
	const piLock = JSON.parse(readFileSync(join(to, "install-lock", "package-lock.json"), "utf8")) as {
		packages: Record<string, { version?: string }>;
	};
	const moved: string[] = [];
	for (const name of Object.keys(manifest.dependencies)) {
		const version = piLock.packages[`node_modules/${name}`]?.version;
		if (!version || manifest.dependencies[name] === version) continue;
		moved.push(`${name} ${manifest.dependencies[name]} → ${version}`);
		manifest.dependencies[name] = version;
	}
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, "\t")}\n`);
	run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"]);

	const scriptChange =
		oldScript === newScript
			? "pi's build script is unchanged."
			: patchApplies
				? "pi's build script changed, and Castro's patch still applies to it."
				: [
						"**Castro's patch no longer applies to pi's build script**, which changed as follows; update `castro.patch` as build/README.md describes.",
						"",
						"```diff",
						createTwoFilesPatch(
							"a/build-coding-agent-bundle.mjs",
							"b/build-coding-agent-bundle.mjs",
							oldScript,
							newScript,
						).trimEnd(),
						"```",
					].join("\n");
	return {
		title: `Upgrade pi from ${current} to ${latest}`,
		body: [
			`Moves Castro to pi ${latest} ([changelog](https://github.com/earendil-works/pi/blob/v${latest}/packages/coding-agent/CHANGELOG.md)), with its build script, installer lockfile and license from its tag.`,
			"",
			scriptChange,
			"",
			`Packages Castro shares with pi, at pi's versions: ${moved.length > 0 ? moved.join(", ") : "none moved"}.`,
		].join("\n"),
		waits: false,
	};
}

async function upgradeNode(major: boolean): Promise<Upgrade | undefined> {
	const current = pinnedNodeVersion();
	const [currentMajor] = parseVersion(current) ?? [];
	const releases = (await getJson("https://nodejs.org/dist/index.json")) as { version: string; lts: string | false }[];
	const candidates = releases.map((release) => ({ ...release, version: release.version.replace(/^v/, "") }));
	const latest = major
		? candidates.find(
				(release) => release.lts !== false && (parseVersion(release.version)?.[0] ?? 0) > (currentMajor ?? 0),
			)
		: candidates.find((release) => parseVersion(release.version)?.[0] === currentMajor);
	if (!latest || compareVersions(latest.version, current) <= 0) return undefined;

	writeFileSync(join(repoDir, ".node-version"), `${latest.version}\n`);
	const manifestPath = join(repoDir, "package.json");
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { engines: { node: string } };
	manifest.engines.node = `>=${latest.version}`;
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, "\t")}\n`);
	run("node", ["build/pin-node.ts"]);
	const notes = `[Node ${latest.version}](https://nodejs.org/en/blog/release/v${latest.version})`;
	if (!major) {
		return {
			title: `Upgrade Node from ${current} to ${latest.version}`,
			body: `Moves Castro to ${notes}, pinned with the SHA-256 of its macOS downloads from its signed SHASUMS256.txt.`,
			waits: false,
		};
	}
	return {
		title: `Move Node from ${current} to ${latest.version}, a new major version`,
		body: [
			`Moves Castro to ${notes}, pinned with the SHA-256 of its macOS downloads from its signed SHASUMS256.txt.`,
			"",
			WAITS,
			"Before merging: the compiled parts of pi packages, which every installed version shares, must work across the move and a rollback; `@types/node` moves with it; and ADR-0013 and the spec name Node's major version.",
		].join("\n"),
		waits: true,
	};
}

async function upgradeNeovim(minor: boolean): Promise<Upgrade | undefined> {
	const current = pinnedNeovim().version;
	const latest = (await latestGithubTag("neovim/neovim")).replace(/^v/, "");
	const [major, minorVersion] = parseVersion(current) ?? [];
	const [latestMajor, latestMinor] = parseVersion(latest) ?? [];
	const sameMinor = major === latestMajor && minorVersion === latestMinor;
	if (minor === sameMinor || compareVersions(latest, current) <= 0) return undefined;
	run("node", ["build/pin-neovim.ts", latest]);
	const notes = `[Neovim ${latest}](https://github.com/neovim/neovim/releases/tag/v${latest})`;
	if (!minor) {
		return {
			title: `Upgrade Neovim from ${current} to ${latest}`,
			body: `Moves Castro to ${notes}, pinned with the SHA-256 GitHub recorded for its macOS downloads.`,
			waits: false,
		};
	}
	return {
		title: `Move Neovim from ${current} to ${latest}, a new minor version`,
		body: [
			`Moves Castro to ${notes}, pinned with the SHA-256 GitHub recorded for its macOS downloads.`,
			"",
			WAITS,
			"Before merging: Neovim's Lua API and Tree-sitter change between minor versions, so the plugins and the parsers may need moving with it, and the editor checked by hand.",
		].join("\n"),
		waits: true,
	};
}

async function upgradeLockfiles(part: "plugins" | "tools"): Promise<Upgrade | undefined> {
	const pluginLockfile = join(repoDir, "nvim", "nvim-pack-lock.json");
	const toolLockfile = join(repoDir, "nvim", "castro-tools-lock.json");
	const before = { plugins: readFileSync(pluginLockfile, "utf8"), tools: readFileSync(toolLockfile, "utf8") };
	if (part === "plugins") run("npm", ["run", "lock-plugins", "--", "--update"]);
	run("npm", ["run", "lock-tools", "--", `--${part}`]);
	const after = { plugins: readFileSync(pluginLockfile, "utf8"), tools: readFileSync(toolLockfile, "utf8") };
	if (after.plugins === before.plugins && after.tools === before.tools) return undefined;
	if (part === "plugins") {
		const revisions = (text: string) =>
			(JSON.parse(text) as { plugins: Record<string, { rev: string; src: string }> }).plugins;
		const old = revisions(before.plugins);
		const changes = Object.entries(revisions(after.plugins))
			.filter(([name, plugin]) => old[name]?.rev !== plugin.rev)
			.map(([name, plugin]) => `- ${name}: ${compareLink(plugin.src, old[name]?.rev, plugin.rev)}`);
		return {
			title: "Upgrade Castro's Neovim plugins",
			body: [
				"Moves the Neovim plugins to the newest versions `nvim/lua/castro/plugins.lua` allows, with the Tree-sitter parsers and plugin files the tool lockfile pins for them:",
				"",
				...(changes.length > 0 ? changes : ["- only the parsers and plugin files moved"]),
			].join("\n"),
			waits: false,
		};
	}
	const versions = (text: string) => {
		const lockfile = JSON.parse(text) as { registry: { tag: string }; tools: Record<string, { version: string }> };
		return { registry: lockfile.registry.tag, tools: lockfile.tools };
	};
	const old = versions(before.tools);
	const now = versions(after.tools);
	const changes = Object.entries(now.tools)
		.filter(([name, tool]) => old.tools[name]?.version !== tool.version)
		.map(([name, tool]) => `- ${name} ${old.tools[name]?.version ?? "(new)"} → ${tool.version}`);
	if (old.registry !== now.registry) changes.push(`- mason's registry ${old.registry} → ${now.registry}`);
	return {
		title: "Upgrade Castro's tools",
		body: [
			"Moves the tools Castro configures and mason's registry to their newest releases, each file pinned with its hash:",
			"",
			...(changes.length > 0 ? changes : ["- the same versions, with files that changed"]),
		].join("\n"),
		waits: false,
	};
}

async function upgradeHerdr(): Promise<Upgrade | undefined> {
	const tools = readCiTools();
	const latest = (await latestGithubTag("herdrdev/herdr")).replace(/^v/, "");
	if (compareVersions(latest, tools.herdr.version) <= 0) return undefined;
	const sha256 = {} as CiTools["herdr"]["sha256"];
	for (const platform of ["darwin-arm64", "darwin-x64"] as const) {
		const url = `https://github.com/herdrdev/herdr/releases/download/v${latest}/${herdrFile(platform)}`;
		sha256[platform] = createHash("sha256")
			.update(Buffer.from(await (await fetchOk(url)).arrayBuffer()))
			.digest("hex");
	}
	const current = tools.herdr.version;
	writeCiTools({ ...tools, herdr: { version: latest, sha256 } });
	return {
		title: `Test with herdr ${latest}, up from ${current}`,
		body: `Moves the herdr CI tests with to [herdr ${latest}](https://github.com/herdrdev/herdr/releases/tag/v${latest}), its newest release, which users run. The end-to-end level still runs on herdr ${tools.herdrMinimum.version} too, the oldest the plugin supports.`,
		waits: false,
	};
}

async function upgradeDotnet(major: boolean): Promise<Upgrade | undefined> {
	const tools = readCiTools();
	const current = tools.dotnetSdk;
	const [currentMajor] = parseVersion(current) ?? [];
	const index = (await getJson(
		"https://dotnetcli.blob.core.windows.net/dotnet/release-metadata/releases-index.json",
	)) as { "releases-index": { "channel-version": string; "latest-sdk": string; "support-phase": string }[] };
	const channels = index["releases-index"].filter((channel) => channel["support-phase"] === "active");
	const majorOf = (channel: { "channel-version": string }) => Number(channel["channel-version"].split(".")[0]);
	const channel = major
		? channels
				.filter((candidate) => majorOf(candidate) > (currentMajor ?? 0))
				.sort((a, b) => majorOf(b) - majorOf(a))[0]
		: channels.find((candidate) => majorOf(candidate) === currentMajor);
	const latest = channel?.["latest-sdk"];
	if (!latest || !parseVersion(latest) || compareVersions(latest, current) <= 0) return undefined;
	writeCiTools({ ...tools, dotnetSdk: latest });
	if (!major) {
		return {
			title: `Test with the .NET SDK ${latest}, up from ${current}`,
			body: `Moves the .NET SDK CI builds the C# fixture with to ${latest}, the newest of .NET ${currentMajor}.`,
			waits: false,
		};
	}
	// The fixture takes any SDK of the major version its global.json names, at least as new as that one.
	const globalJson = join(repoDir, "test", "fixtures", "csharp", "global.json");
	const settings = JSON.parse(readFileSync(globalJson, "utf8")) as { sdk: { version: string } };
	settings.sdk.version = latest;
	writeFileSync(globalJson, `${JSON.stringify(settings, null, "\t")}\n`);
	return {
		title: `Move the .NET SDK CI tests with from ${current} to ${latest}, a new major version`,
		body: [
			`Moves the .NET SDK CI builds the C# fixture with, and the oldest the fixture takes, to ${latest}.`,
			"",
			WAITS,
			"Before merging: developers need this SDK for the tests, and Roslyn's behaviour with it is worth a look in the editor.",
		].join("\n"),
		waits: true,
	};
}

function writeCiTools(tools: CiTools): void {
	writeFileSync(CI_TOOLS, `${JSON.stringify(tools, null, "\t")}\n`);
}

/** A link to what changed between two revisions of a plugin's repository. */
function compareLink(source: string, from: string | undefined, to: string): string {
	const repository = source.replace(/\.git$/, "");
	if (!from) return `added at [${to.slice(0, 7)}](${repository}/commit/${to})`;
	return `[${from.slice(0, 7)}…${to.slice(0, 7)}](${repository}/compare/${from}...${to})`;
}

/** The tag GitHub's releases/latest redirects to, which counts against no API limit. */
async function latestGithubTag(repository: string): Promise<string> {
	const response = await fetch(`https://github.com/${repository}/releases/latest`, {
		method: "HEAD",
		redirect: "manual",
	});
	const tag = /\/releases\/tag\/([^/?#]+)$/.exec(response.headers.get("location") ?? "")?.[1];
	if (!tag) throw new Error(`GitHub names no newest release of ${repository} (HTTP ${response.status})`);
	return decodeURIComponent(tag);
}

async function fetchOk(url: string): Promise<Response> {
	const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
	if (!response.ok) throw new Error(`Could not read ${url}: HTTP ${response.status}`);
	return response;
}

async function getJson(url: string): Promise<unknown> {
	return (await fetchOk(url)).json();
}

async function getText(url: string): Promise<string> {
	return (await fetchOk(url)).text();
}

function run(command: string, args: string[]): void {
	const result = spawnSync(command, args, { cwd: repoDir, stdio: "inherit" });
	if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}
