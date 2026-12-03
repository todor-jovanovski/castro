import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoDir } from "./paths.ts";

const github = join(repoDir, ".github");

describe("Dependabot's pull requests", () => {
	it("are closed when they move a package dependabot.yml leaves to the pi upgrade, and only then", () => {
		// The first npm entry, Castro's own packages: the dependencies it ignores in every version.
		const config = readFileSync(join(github, "dependabot.yml"), "utf8");
		const castrosOwn = config.slice(config.indexOf("package-ecosystem: npm"), config.indexOf("groups:"));
		const ignored = [...castrosOwn.matchAll(/- dependency-name: "?([^"\n]+)"?\n(?!\s+update-types)/g)].map(
			(match) => match[1],
		);
		const workflow = readFileSync(join(github, "workflows", "dependabot-auto-merge.yml"), "utf8");
		const closed = /grep -qE '\^\(([^)]+)\)\$'/.exec(workflow)?.[1]?.split("|");
		expect(closed?.map((name) => name.replace(".+", "*"))).toEqual(ignored);
	});
});
