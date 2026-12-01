// Checks a release's build provenance (ADR-0021): the Sigstore bundle published beside the release's package, which
// GitHub's attest action made when CI built it. Sigstore's verifier checks its signature, its certificate and the
// transparency log's record of it against Sigstore's trust root; Castro then requires the signer to be the release
// workflow of Castro's repository at the release's tag, and the package to be the file it attests.
import { bundleFromJSON } from "@sigstore/bundle";
import type { TrustedRoot } from "@sigstore/protobuf-specs";
import { toSignedEntity, toTrustMaterial, Verifier } from "@sigstore/verify";

/** What a release's provenance must say. */
export interface ExpectedProvenance {
	/** The GitHub repository, as owner/name. */
	repository: string;
	/** The workflow that built it, as a path in the repository. */
	workflow: string;
	/** The git ref the workflow ran for, such as refs/tags/v0.2.0. */
	ref: string;
	/** The file it attests, by its name and SHA-256. */
	subject: { name: string; sha256: string };
}

const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
const SLSA_PROVENANCE_V1 = "https://slsa.dev/provenance/v1";
const IN_TOTO_STATEMENT_V1 = "https://in-toto.io/Statement/v1";

interface InTotoStatement {
	_type?: string;
	predicateType?: string;
	subject?: { name?: string; digest?: Record<string, string> }[];
	predicate?: {
		buildDefinition?: { externalParameters?: { workflow?: { repository?: string; path?: string; ref?: string } } };
	};
}

/** Throws, saying why, unless the bundle proves that the workflow built the subject from the ref. */
export function verifyProvenance(bundleJson: unknown, expected: ExpectedProvenance, trustedRoot: TrustedRoot): void {
	const bundle = bundleFromJSON(bundleJson);
	if (bundle.content.$case !== "dsseEnvelope") throw new Error("The attestation holds no signed statement");
	const verifier = new Verifier(toTrustMaterial(trustedRoot), {
		tlogThreshold: 1,
		ctlogThreshold: 1,
		timestampThreshold: 1,
	});
	const signer = `https://github.com/${expected.repository}/${expected.workflow}@${expected.ref}`;
	try {
		verifier.verify(toSignedEntity(bundle), {
			subjectAlternativeName: signer,
			extensions: { issuer: GITHUB_ACTIONS_ISSUER },
		});
	} catch (error) {
		throw new Error(`The attestation does not verify as signed by ${signer}: ${(error as Error).message}`);
	}

	const { payload, payloadType } = bundle.content.dsseEnvelope;
	if (payloadType !== "application/vnd.in-toto+json") throw new Error(`The attestation signs a ${payloadType}`);
	const statement = JSON.parse(payload.toString("utf8")) as InTotoStatement;
	if (statement._type !== IN_TOTO_STATEMENT_V1 || statement.predicateType !== SLSA_PROVENANCE_V1) {
		throw new Error(`The attestation is not SLSA build provenance, but ${statement.predicateType}`);
	}
	const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow;
	if (
		workflow?.repository !== `https://github.com/${expected.repository}` ||
		workflow.path !== expected.workflow ||
		workflow.ref !== expected.ref
	) {
		throw new Error(`The attestation names the build ${JSON.stringify(workflow)}, not ${signer}`);
	}
	const subject = statement.subject?.find((candidate) => candidate.name === expected.subject.name);
	if (!subject) throw new Error(`The attestation does not attest ${expected.subject.name}`);
	if (subject.digest?.sha256 !== expected.subject.sha256) {
		throw new Error(
			`${expected.subject.name} has the SHA-256 ${expected.subject.sha256}, but the attestation attests ${subject.digest?.sha256}`,
		);
	}
}
