// What CI tests Castro with besides its own pins, in build/ci-tools.json, which the upgrade job moves (ADR-0021):
//   herdr          herdr's newest release, which users run, with the SHA-256 of its macOS downloads
//   herdrMinimum   the oldest herdr Castro's plugin supports, its min_herdr_version, which the end-to-end level runs
//                  on for each release; it changes only by hand, when Castro starts relying on something newer
//   dotnetSdk      the .NET SDK Roslyn builds the C# fixture with; the fixture's global.json takes any SDK of its major
//                  at least as new as the one it names
// node build/ci-tools.ts github-output [--minimum-herdr] writes this runner's herdr and .NET SDK as step outputs.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
// It runs before npm ci, so it uses Node's built-ins alone.
import type { Platform } from "../src/setup/runtimes.ts";
import { repoDir } from "./paths.ts";

const PLATFORMS: readonly Platform[] = ["darwin-arm64", "darwin-x64"];

export interface HerdrPin {
	version: string;
	sha256: Record<Platform, string>;
}

export interface CiTools {
	herdr: HerdrPin;
	herdrMinimum: HerdrPin;
	dotnetSdk: string;
}

export const CI_TOOLS = join(repoDir, "build", "ci-tools.json");

/** herdr's release file for a Mac, as its releases name them. */
export function herdrFile(platform: Platform): string {
	return `herdr-macos-${platform === "darwin-arm64" ? "aarch64" : "x86_64"}`;
}

export function readCiTools(): CiTools {
	const tools = JSON.parse(readFileSync(CI_TOOLS, "utf8")) as CiTools;
	for (const pin of [tools.herdr, tools.herdrMinimum]) {
		if (!/^\d+\.\d+\.\d+$/.test(pin?.version ?? "")) throw new Error(`${CI_TOOLS} pins no valid herdr version`);
		for (const platform of PLATFORMS) {
			if (!/^[0-9a-f]{64}$/.test(pin.sha256?.[platform] ?? "")) {
				throw new Error(`${CI_TOOLS} pins herdr ${pin.version} without a SHA-256 for ${platform}`);
			}
		}
	}
	if (!/^\d+\.\d+\.\d+$/.test(tools.dotnetSdk ?? "")) throw new Error(`${CI_TOOLS} pins no valid .NET SDK`);
	return tools;
}

if (import.meta.main) {
	const [command, ...flags] = process.argv.slice(2);
	const output = process.env.GITHUB_OUTPUT;
	if (command !== "github-output" || !output) {
		throw new Error("Usage, in GitHub Actions: node build/ci-tools.ts github-output [--minimum-herdr]");
	}
	const tools = readCiTools();
	const herdr = flags.includes("--minimum-herdr") ? tools.herdrMinimum : tools.herdr;
	// A hosted runner's Node is native to its Mac.
	const platform: Platform = process.arch === "arm64" ? "darwin-arm64" : "darwin-x64";
	const file = herdrFile(platform);
	appendFileSync(
		output,
		[
			`herdr-version=${herdr.version}`,
			`herdr-url=https://github.com/herdrdev/herdr/releases/download/v${herdr.version}/${file}`,
			`herdr-sha256=${herdr.sha256[platform]}`,
			`dotnet-sdk=${tools.dotnetSdk}`,
			"",
		].join("\n"),
	);
}
