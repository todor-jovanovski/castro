// npm run pin-node: pins the SHA-256 of the macOS downloads of the Node in .node-version into build/node/<version>.json.
// The hashes come from nodejs.org's SHASUMS256.txt, whose signature must verify against Node's release keys, fetched
// from GitHub, so a tampered download is caught even if one of the two hosts is compromised.
// Needs gpg; Castro's installs only compare downloads against these pinned hashes.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NODE_PLATFORMS, type NodePin, type NodePlatform } from "../src/setup/castro-package.ts";
import { nodePinsDir, pinnedNodeVersion } from "./node.ts";

const RELEASE_KEYRING = "https://github.com/nodejs/release-keys/raw/HEAD/gpg/pubring.kbx";

const version = pinnedNodeVersion();
const release = `https://nodejs.org/dist/v${version}`;
const [shasums, signature, keyring] = await Promise.all([
	download(`${release}/SHASUMS256.txt`),
	download(`${release}/SHASUMS256.txt.sig`),
	download(RELEASE_KEYRING),
]);
verifySignature(shasums, signature, keyring);

const hashes = new Map(
	shasums
		.toString("utf8")
		.split("\n")
		.map((line) => line.trim().split(/\s+/))
		.filter((fields): fields is [string, string] => fields.length === 2)
		.map(([sha256, file]) => [file, sha256]),
);
const downloads = Object.fromEntries(
	NODE_PLATFORMS.map((platform) => {
		const file = `node-v${version}-${platform}.tar.xz`;
		const sha256 = hashes.get(file);
		if (!sha256) throw new Error(`SHASUMS256.txt for Node ${version} lists no ${file}`);
		return [platform, { file, sha256 }];
	}),
) as Record<NodePlatform, { file: string; sha256: string }>;
const pin: NodePin = { version, downloads };

for (const file of readdirSync(nodePinsDir)) rmSync(join(nodePinsDir, file));
writeFileSync(join(nodePinsDir, `${version}.json`), `${JSON.stringify(pin, null, "\t")}\n`);
console.log(`Pinned Node ${version}'s macOS downloads in build/node/${version}.json`);

async function download(url: string): Promise<Buffer> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`Could not download ${url}: HTTP ${response.status}`);
	return Buffer.from(await response.arrayBuffer());
}

function verifySignature(data: Buffer, signature: Buffer, keyring: Buffer): void {
	const dir = mkdtempSync(join(tmpdir(), "castro-pin-node-"));
	try {
		const paths = { data: join(dir, "SHASUMS256.txt"), signature: join(dir, "SHASUMS256.txt.sig") };
		writeFileSync(paths.data, data);
		writeFileSync(paths.signature, signature);
		writeFileSync(join(dir, "pubring.kbx"), keyring);
		const result = spawnSync(
			"gpg",
			[
				"--homedir",
				dir,
				"--no-default-keyring",
				"--keyring",
				join(dir, "pubring.kbx"),
				"--status-fd",
				"1",
				"--verify",
				paths.signature,
				paths.data,
			],
			{ encoding: "utf8" },
		);
		if (result.error) throw new Error(`Could not run gpg to verify Node's SHASUMS256.txt: ${result.error.message}`);
		if (result.status !== 0 || !/^\[GNUPG:\] VALIDSIG /m.test(result.stdout)) {
			throw new Error(
				`Node ${version}'s SHASUMS256.txt does not verify against Node's release keys:\n${result.stderr}`,
			);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
