// npm run upgrade -- <component> [--summary <file>]: moves one thing Castro pins to its newest version (ADR-0021), leaving the change in the checkout. The upgrade workflow writes its title and description, or
// that it is at its newest version, into the summary file, and build/propose-upgrade.ts proposes it as a pull request,
// or closes the one left open.
//   pi            pi's newest release: its build script, installer lockfile and license at its tag, the packages
//                 Castro shares with it at pi's versions, and whether Castro's patch still applies (ADR-0014)
//   node          the newest Node of the major version Castro runs on (ADR-0016)
//   node-major    the newest Node LTS of a newer major version, which waits for you
//   search-tools  the newest ripgrep and fd, which pi searches with
// It finds the newest releases on GitHub through the redirect from releases/latest, which no API limit counts; only
// pinning a search tool reads the API, with the token in GITHUB_TOKEN.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyPatch, createTwoFilesPatch } from "diff";
import { FD, RIPGREP } from "../src/setup/runtimes.ts";
import { compareVersions, parseVersion } from "../src/setup/versions.ts";
import { githubRepository, latestGithubTag } from "./github-releases.ts";
import { repoDir } from "./paths.ts";
import { pinned, pinnedNodeVersion } from "./runtimes.ts";
import { COMPONENTS, type Component, isComponent } from "./upgrade-components.ts";

interface Upgrade {
	title: string;
	body: string;
}

const WAITS =
	"This upgrade waits for you: it does not merge on its own, since what it changes reaches beyond what the tests cover.";

const [component, summaryFlag, summaryFile] = process.argv.slice(2);
if (
	!component ||
	!isComponent(component) ||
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
		case "search-tools":
			return upgradeSearchTools();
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
		};
	}
	return {
		title: `Move Node from ${current} to ${latest.version}, a new major version`,
		body: [
			`Moves Castro to ${notes}, pinned with the SHA-256 of its macOS downloads from its signed SHASUMS256.txt.`,
			"",
			WAITS,
			"Before merging: move `@types/node` with it, as Dependabot leaves its major versions to you, and try it as a `castro update` from a release on the current major version and a `castro rollback`, with pi packages that have compiled parts, which install again into the new major version's folders (ADR-0022).",
		].join("\n"),
	};
}

async function upgradeSearchTools(): Promise<Upgrade | undefined> {
	const moved: string[] = [];
	for (const tool of [RIPGREP, FD]) {
		const repository = githubRepository(tool);
		const current = pinned(tool).version;
		const tag = await latestGithubTag(repository);
		const latest = tag.replace(/^v/, "");
		if (compareVersions(latest, current) <= 0) continue;
		run("node", ["build/pin-search-tool.ts", tool.dir, latest]);
		moved.push(`${tool.name} from ${current} to [${latest}](https://github.com/${repository}/releases/tag/${tag})`);
	}
	if (moved.length === 0) return undefined;
	return {
		title: "Upgrade the tools pi searches with",
		body: `Moves ${moved.join(", and ")}, pinned with the SHA-256 GitHub recorded for the macOS downloads.`,
	};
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
