// Where Castro's releases come from (ADR-0021): the GitHub repository package.json names, and the workflow there that
// builds and attests them, which castro update requires a release's attestation to name.
import type { ReleaseSource } from "../src/setup/castro-package.ts";

export const RELEASE_WORKFLOW = ".github/workflows/release.yml";

export function releaseSource(manifest: Record<string, unknown>): ReleaseSource {
	const url = (manifest.repository as { url?: unknown } | undefined)?.url;
	const repository = typeof url === "string" ? /github\.com[/:]([^/]+\/[^/.]+?)(\.git)?$/.exec(url)?.[1] : undefined;
	if (!repository) throw new Error("package.json's repository names no GitHub repository for Castro's releases");
	return { repository, workflow: RELEASE_WORKFLOW };
}
