// Against a real attestation: the SLSA build provenance GitHub's CLI published for its 2.106.0 release from its GitHub
// Actions workflow, of the kind Castro's release workflow publishes through GitHub's attest action, with Sigstore's
// trust root as it was when the fixture was taken (test/fixtures/attestation).
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { TrustedRoot } from "@sigstore/protobuf-specs";
import { describe, expect, it } from "vitest";
import { type ExpectedProvenance, verifyProvenance } from "./attestation.ts";

const FIXTURES = resolve(import.meta.dirname, "..", "..", "test", "fixtures", "attestation");
const bundle = JSON.parse(readFileSync(join(FIXTURES, "gh-2.106.0.sigstore.json"), "utf8")) as {
	dsseEnvelope: { payload: string };
};
const trustedRoot = TrustedRoot.fromJSON(JSON.parse(readFileSync(join(FIXTURES, "trusted-root.json"), "utf8")));

const expected: ExpectedProvenance = {
	repository: "cli/cli",
	workflow: ".github/workflows/deployment.yml",
	ref: "refs/heads/trunk",
	subject: {
		name: "gh_2.106.0_macOS_arm64.zip",
		sha256: "22b2b723dfbc69b6022b1b08604ff51c0db5aa8b6774b4ced1a47b8413a995d6",
	},
};

describe("a release's build provenance", () => {
	it("verifies when the workflow at the ref signed it for the file", () => {
		expect(() => verifyProvenance(bundle, expected, trustedRoot)).not.toThrow();
	});

	it("is refused for another file, another repository, workflow or ref", () => {
		expect(() =>
			verifyProvenance(bundle, { ...expected, subject: { ...expected.subject, sha256: "0".repeat(64) } }, trustedRoot),
		).toThrow(`gh_2.106.0_macOS_arm64.zip has the SHA-256 ${"0".repeat(64)}, but the attestation attests 22b2b7`);
		expect(() =>
			verifyProvenance(
				bundle,
				{ ...expected, subject: { ...expected.subject, name: "castro-0.2.0.tar.gz" } },
				trustedRoot,
			),
		).toThrow("The attestation does not attest castro-0.2.0.tar.gz");
		for (const other of [
			{ repository: "todor-jovanovski/castro" },
			{ workflow: ".github/workflows/release.yml" },
			{ ref: "refs/tags/v2.106.0" },
		]) {
			expect(() => verifyProvenance(bundle, { ...expected, ...other }, trustedRoot)).toThrow(
				/^The attestation does not verify as signed by https:\/\/github\.com\//,
			);
		}
	});

	it("is refused when its statement was changed after signing", () => {
		const statement = JSON.parse(Buffer.from(bundle.dsseEnvelope.payload, "base64").toString("utf8")) as {
			subject: { name: string; digest: { sha256: string } }[];
		};
		const attested = statement.subject.find((subject) => subject.name === expected.subject.name);
		if (attested) attested.digest.sha256 = "1".repeat(64);
		const tampered = {
			...bundle,
			dsseEnvelope: { ...bundle.dsseEnvelope, payload: Buffer.from(JSON.stringify(statement)).toString("base64") },
		};
		expect(() =>
			verifyProvenance(
				tampered,
				{ ...expected, subject: { ...expected.subject, sha256: "1".repeat(64) } },
				trustedRoot,
			),
		).toThrow(/^The attestation does not verify as signed by/);
	});

	it("is refused when it is no Sigstore bundle", () => {
		expect(() => verifyProvenance({ mediaType: "text/plain" }, expected, trustedRoot)).toThrow();
	});
});
