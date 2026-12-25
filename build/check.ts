// npm run check: everything CI checks, which is lint, type checks, the build, the test levels and the reproduction
// check, on the Node .node-version pins rather than whatever Node the PATH has, so the suite always tests the Node
// Castro runs on. That Node is downloaded into .build, as the tests download it, unless it already runs this.
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { NODE } from "../src/setup/runtimes.ts";
import { pinnedProgram } from "./runtime-cache.ts";
import { pinnedNodeVersion } from "./runtimes.ts";

const STEPS = ["lint", "typecheck", "build", "test:all", "test:reproduce"];

const env =
	process.versions.node === pinnedNodeVersion()
		? process.env
		: { ...process.env, PATH: `${dirname(await pinnedProgram(NODE))}:${process.env.PATH ?? ""}` };
for (const step of STEPS) {
	const result = spawnSync("npm", ["run", step], { stdio: "inherit", env });
	if (result.status !== 0) process.exit(result.status ?? 1);
}
