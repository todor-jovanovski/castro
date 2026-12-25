// npm run pin-search-tool -- <ripgrep|fd> <version>: pins the SHA-256 of a release's macOS downloads into
// build/<tool>/<version>.json, replacing the pin there.
// Neither project signs its releases, so the hashes are the digests GitHub computed when the release's files were
// uploaded, and each download is hashed here too, so a file that changed since then is caught.
import { createHash } from "node:crypto";
import { FD, PLATFORMS, RIPGREP, type RuntimePin } from "../src/setup/runtimes.ts";
import { githubRepository } from "./github-releases.ts";
import { writePin } from "./runtimes.ts";

const [name, version] = process.argv.slice(2);
const tool = [RIPGREP, FD].find((candidate) => candidate.dir === name);
if (!tool || !version || !/^\d+\.\d+\.\d+$/.test(version)) {
	console.error("Usage: npm run pin-search-tool -- <ripgrep|fd> <version>, such as ripgrep 16.0.0");
	process.exit(1);
}

const release = (await getJson(
	`https://api.github.com/repos/${githubRepository(tool)}/releases/tags/${tool.tag(version)}`,
)) as { assets: { name: string; digest: string | null; browser_download_url: string }[] };
const downloads = {} as RuntimePin["downloads"];
for (const platform of PLATFORMS) {
	const file = tool.file(version, platform);
	const asset = release.assets.find((candidate) => candidate.name === file);
	const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
	if (!asset || !sha256) throw new Error(`${tool.name} ${version}'s release has no ${file} with a SHA-256 digest`);
	const response = await fetch(asset.browser_download_url);
	if (!response.ok) throw new Error(`Could not download ${asset.browser_download_url}: HTTP ${response.status}`);
	const actual = createHash("sha256")
		.update(Buffer.from(await response.arrayBuffer()))
		.digest("hex");
	if (actual !== sha256) throw new Error(`${file} has SHA-256 ${actual}, but GitHub recorded ${sha256} for it`);
	downloads[platform] = { file, sha256 };
}
writePin(tool, { version, downloads });

/** GitHub's API, with the token in GITHUB_TOKEN when there is one, as in CI, whose shared addresses use up its limit. */
async function getJson(url: string): Promise<unknown> {
	const token = process.env.GITHUB_TOKEN;
	const response = await fetch(url, {
		headers: { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
	});
	if (!response.ok) throw new Error(`Could not read ${url}: HTTP ${response.status}`);
	return response.json();
}
