// Reading Castro's releases from a stand-in for GitHub's web; checking build provenance itself is attestation.ts's,
// against a real attestation.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { packRelease } from "../../build/release-pack.ts";
import { type ReleasesServer, startReleasesServer } from "../../test/support/releases-server.ts";
import type { ExpectedProvenance } from "./attestation.ts";
import type { ReleaseSource } from "./castro-package.ts";
import { downloadRelease, latestRelease } from "./releases.ts";
import { NEOVIM, NODE, PLATFORMS, type Runtime, type RuntimePin } from "./runtimes.ts";

const source: ReleaseSource = { repository: "todor-jovanovski/castro", workflow: ".github/workflows/release.yml" };

let root: string;
let server: ReleasesServer | undefined;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "castro-releases-"));
});

afterEach(async () => {
	await server?.close();
	server = undefined;
	rmSync(root, { recursive: true, force: true });
});

function fakePin(runtime: Runtime, version: string): RuntimePin {
	const downloads = Object.fromEntries(
		PLATFORMS.map((platform) => [platform, { file: runtime.file(version, platform), sha256: "0".repeat(64) }]),
	);
	return { version, downloads } as RuntimePin;
}

/** A release's package file for a package of this build, and its SHA-256. */
function releasePackage(build: string): { file: Buffer; sha256: string } {
	const dir = join(root, "package", build);
	mkdirSync(join(dir, "bin"), { recursive: true });
	writeFileSync(join(dir, "bin", "castro.js"), "");
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({
			name: "castro",
			version: build.replace(/\+.*/, ""),
			castro: {
				build,
				node: fakePin(NODE, "24.16.0"),
				neovim: fakePin(NEOVIM, "0.12.4"),
				editorPlugins: "0123456789abcdef",
				releases: source,
			},
		}),
	);
	const path = join(root, `${build}.tar.gz`);
	const sha256 = packRelease(dir, path);
	return { file: readFileSync(path), sha256 };
}

const env = () => ({ CASTRO_RELEASES_URL: server?.url ?? "" });

describe("the newest release", () => {
	it("is the tag GitHub's releases/latest redirects to", async () => {
		server = await startReleasesServer({ repository: source.repository, latestTag: "v0.3.1" });
		expect(await latestRelease(source, { env: env() })).toEqual({ tag: "v0.3.1", version: "0.3.1" });
		expect(server.requests).toEqual(["/todor-jovanovski/castro/releases/latest"]);
	});

	it("is none while the repository has no release", async () => {
		server = await startReleasesServer({ repository: source.repository });
		expect(await latestRelease(source, { env: env() })).toBeUndefined();
	});

	it("says why GitHub could not be reached", async () => {
		await expect(latestRelease(source, { env: { CASTRO_RELEASES_URL: "http://127.0.0.1:1" } })).rejects.toThrow(
			/^Could not reach GitHub for Castro's newest release: fetch failed \(.+\)$/,
		);
	});

	it("fails for a repository GitHub does not show, and a tag that names no version", async () => {
		server = await startReleasesServer({ repository: "someone/else", latestTag: "v1.0.0" });
		await expect(latestRelease(source, { env: env() })).rejects.toThrow(
			"GitHub shows no releases of todor-jovanovski/castro",
		);
		await server.close();
		server = await startReleasesServer({ repository: source.repository, latestTag: "nightly" });
		await expect(latestRelease(source, { env: env() })).rejects.toThrow("is nightly, which names no version");
	});
});

describe("downloading a release", () => {
	it("checks its package against its provenance, then extracts it for installing", async () => {
		const { file, sha256 } = releasePackage("0.3.1");
		server = await startReleasesServer({
			repository: source.repository,
			files: { "v0.3.1/castro-0.3.1.tar.gz": file, "v0.3.1/castro-0.3.1.tar.gz.sigstore.json": '{"bundle":1}' },
		});
		const checked: [unknown, ExpectedProvenance][] = [];
		const downloaded = await downloadRelease(
			source,
			{ tag: "v0.3.1", version: "0.3.1" },
			(bundle, expected) => checked.push([bundle, expected]),
			{ env: env() },
		);
		try {
			expect(checked).toEqual([
				[
					{ bundle: 1 },
					{
						repository: "todor-jovanovski/castro",
						workflow: ".github/workflows/release.yml",
						ref: "refs/tags/v0.3.1",
						subject: { name: "castro-0.3.1.tar.gz", sha256 },
					},
				],
			]);
			expect(downloaded.pkg).toMatchObject({ build: "0.3.1", version: "0.3.1" });
		} finally {
			downloaded.dispose();
		}
		expect(() => readFileSync(join(downloaded.pkg.dir, "package.json"))).toThrow();
	});

	it("installs nothing whose provenance fails, or that holds another build", async () => {
		const { file } = releasePackage("0.3.1+abcdef0");
		server = await startReleasesServer({
			repository: source.repository,
			files: { "v0.3.1/castro-0.3.1.tar.gz": file, "v0.3.1/castro-0.3.1.tar.gz.sigstore.json": "{}" },
		});
		const release = { tag: "v0.3.1", version: "0.3.1" };
		await expect(
			downloadRelease(
				source,
				release,
				() => {
					throw new Error("The attestation does not verify");
				},
				{ env: env() },
			),
		).rejects.toThrow("The attestation does not verify");
		await expect(downloadRelease(source, release, () => {}, { env: env() })).rejects.toThrow(
			"castro-0.3.1.tar.gz holds the build 0.3.1+abcdef0, not the release 0.3.1",
		);
	});

	it("fails when a file is missing from the release", async () => {
		server = await startReleasesServer({ repository: source.repository, files: {} });
		await expect(
			downloadRelease(source, { tag: "v0.3.1", version: "0.3.1" }, () => {}, { env: env() }),
		).rejects.toThrow(/Could not download .*castro-0\.3\.1\.tar\.gz\.sigstore\.json: HTTP 404/);
	});
});
