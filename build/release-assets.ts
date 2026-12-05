// node build/release-assets.ts <package folder> <tag> <out folder>: writes what the release workflow publishes for a
// tag (ADR-0021) from the package CI built and tested for it: castro-<version>.tar.gz, install.sh and notes.md, the
// commits since the tag before it. Needs the repository's history and tags, and the package to be the tag's release
// build, identified by its version alone.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readCastroPackage } from "../src/setup/castro-package.ts";
import { installScript } from "./install-script.ts";
import { packageFileName, packRelease, releaseNotes } from "./release-pack.ts";

const [packageArg, tag, outArg] = process.argv.slice(2);
if (!packageArg || !tag || !outArg) throw new Error("Usage: node build/release-assets.ts <package> <tag> <out>");
const pkg = readCastroPackage(resolve(packageArg));
if (tag !== `v${pkg.version}` || pkg.build !== pkg.version) {
	throw new Error(`The package is the build ${pkg.build}, not the release build of ${tag}`);
}
if (!pkg.releases) throw new Error("The package names no repository for its releases");
const out = resolve(outArg);
mkdirSync(out, { recursive: true });

const repository = `https://github.com/${pkg.releases.repository}`;
const packageFile = packageFileName(pkg.version);
const packageSha256 = packRelease(pkg.dir, join(out, packageFile));
writeFileSync(
	join(out, "install.sh"),
	installScript({
		version: pkg.version,
		releaseUrl: `${repository}/releases/tag/${tag}`,
		packageUrl: `${repository}/releases/download/${tag}/${packageFile}`,
		packageSha256,
		node: pkg.node,
	}),
	{ mode: 0o755 },
);

// The first release has no tag before it, and its notes list no commits. Following main's first parents lists each
// pull request once, by its merge commit, which takes its title, and leaves out the commits on its branch.
const previous = git(["describe", "--tags", "--abbrev=0", "--match", "v*", `${tag}^`], { optional: true });
const commits = previous
	? git(["log", "--first-parent", "--format=%s", `${previous}..${tag}`])
			.split("\n")
			.filter(Boolean)
	: [];
const piVersion = (JSON.parse(readFileSync(join(pkg.dir, "pi", "package.json"), "utf8")) as { version: string })
	.version;
writeFileSync(
	join(out, "notes.md"),
	releaseNotes(pkg, piVersion, `${repository}/releases/download/${tag}/install.sh`, commits),
);
console.log(`Wrote ${packageFile} (SHA-256 ${packageSha256}), install.sh and notes.md into ${out}`);

/** git's output; an optional command that fails gives an empty string. */
function git(args: string[], { optional = false } = {}): string {
	const result = spawnSync("git", args, { encoding: "utf8" });
	if (result.status === 0) return result.stdout.trim();
	if (optional) return "";
	throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim() || result.error?.message}`);
}
