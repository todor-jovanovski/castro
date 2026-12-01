// npm run pin-neovim -- <version>: pins the SHA-256 of a Neovim release's macOS downloads into
// build/neovim/<version>.json, replacing the pin there (ADR-0017).
// Neovim signs nothing, so the hashes are the digests GitHub computed when the release's files were uploaded, and each
// download is hashed here too, so a file that changed since then is caught.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NEOVIM, PLATFORMS, type Platform, type RuntimePin } from "../src/setup/runtimes.ts";
import { pinsDir } from "./runtimes.ts";

const version = process.argv[2]?.replace(/^v/, "");
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
	console.error("Usage: npm run pin-neovim -- <version>, such as 0.12.4");
	process.exit(1);
}

const release = (await getJson(`https://api.github.com/repos/neovim/neovim/releases/tags/v${version}`)) as {
	assets: { name: string; digest: string | null; browser_download_url: string }[];
};
const downloads = {} as Record<Platform, { file: string; sha256: string }>;
for (const platform of PLATFORMS) {
	const file = NEOVIM.file(version, platform);
	const asset = release.assets.find((candidate) => candidate.name === file);
	const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
	if (!asset || !sha256) throw new Error(`Neovim ${version}'s release has no ${file} with a SHA-256 digest`);
	const response = await fetch(asset.browser_download_url);
	if (!response.ok) throw new Error(`Could not download ${asset.browser_download_url}: HTTP ${response.status}`);
	const actual = createHash("sha256")
		.update(Buffer.from(await response.arrayBuffer()))
		.digest("hex");
	if (actual !== sha256) throw new Error(`${file} has SHA-256 ${actual}, but GitHub recorded ${sha256} for it`);
	downloads[platform] = { file, sha256 };
}
const pin: RuntimePin = { version, downloads };

const dir = pinsDir(NEOVIM);
mkdirSync(dir, { recursive: true });
for (const file of readdirSync(dir)) rmSync(join(dir, file));
writeFileSync(join(dir, `${version}.json`), `${JSON.stringify(pin, null, "\t")}\n`);
console.log(`Pinned Neovim ${version}'s macOS downloads in build/neovim/${version}.json`);

/** GitHub's API, with the token in GITHUB_TOKEN when there is one, as in CI, whose shared addresses use up its limit. */
async function getJson(url: string): Promise<unknown> {
	const token = process.env.GITHUB_TOKEN;
	const response = await fetch(url, {
		headers: { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
	});
	if (!response.ok) throw new Error(`Could not read ${url}: HTTP ${response.status}`);
	return response.json();
}
