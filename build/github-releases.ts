// The releases on GitHub of what Castro pins.
import type { Runtime } from "../src/setup/runtimes.ts";

/** The repository, as owner/name, whose releases a runtime is downloaded from. */
export function githubRepository(runtime: Runtime): string {
	const repository = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download$/.exec(runtime.defaultMirror)?.[1];
	if (!repository) throw new Error(`${runtime.name} is not downloaded from GitHub's releases`);
	return repository;
}

/** The tag GitHub's releases/latest redirects to, which counts against no API limit. */
export async function latestGithubTag(repository: string): Promise<string> {
	const response = await fetch(`https://github.com/${repository}/releases/latest`, {
		method: "HEAD",
		redirect: "manual",
	});
	const tag = /\/releases\/tag\/([^/?#]+)$/.exec(response.headers.get("location") ?? "")?.[1];
	if (!tag) throw new Error(`GitHub names no newest release of ${repository} (HTTP ${response.status})`);
	return decodeURIComponent(tag);
}
