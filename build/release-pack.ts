// What a release carries besides its attestation (ADR-0021): the package as castro-<version>.tar.gz, one for both
// Macs, install.sh for a Mac without Castro, and the release's notes.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CastroPackage } from "../src/setup/castro-package.ts";

/** The release's package file, named after its version. */
export function packageFileName(version: string): string {
	return `castro-${version}.tar.gz`;
}

/**
 * Packs a built package as one castro folder in a gzipped tarball, without macOS's extended attributes and with no
 * owner of the Mac that packed it, and returns its SHA-256.
 */
export function packRelease(packageDir: string, file: string): string {
	const staging = mkdtempSync(join(tmpdir(), "castro-pack-"));
	try {
		cpSync(packageDir, join(staging, "castro"), { recursive: true, mode: constants.COPYFILE_FICLONE });
		const tar = spawnSync(
			"/usr/bin/tar",
			[
				"-czf",
				file,
				"--no-mac-metadata",
				"--no-xattrs",
				"--uid",
				"0",
				"--gid",
				"0",
				"--uname",
				"root",
				"--gname",
				"wheel",
				"-C",
				staging,
				"castro",
			],
			{ encoding: "utf8", env: { ...process.env, COPYFILE_DISABLE: "1" } },
		);
		if (tar.status !== 0) throw new Error(`Could not pack ${packageDir}: ${tar.stderr.trim() || tar.error?.message}`);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** The release's notes: what it runs on, how to install it, and the commits since the release before it. */
export function releaseNotes(pkg: CastroPackage, piVersion: string, installUrl: string, commits: string[]): string {
	const changes = commits.length > 0 ? commits.map((subject) => `- ${subject}`).join("\n") : "- The first release.";
	return `Castro ${pkg.version} runs on pi ${piVersion}, Node ${pkg.node.version} and Neovim ${pkg.neovim.version}, on macOS.

\`castro update\` moves an installed Castro to it, and on a Mac without Castro this installs it:

\`\`\`sh
curl -fsSL ${installUrl} | sh
\`\`\`

## Changes

${changes}
`;
}
