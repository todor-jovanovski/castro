import module from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

module.enableCompileCache?.();

const castroHome = process.env.CASTRO_HOME ?? join(homedir(), ".castro");

process.title = "castro";
// pi reads its folder from this variable; Castro always owns it, whatever the caller's environment says.
process.env.PI_CODING_AGENT_DIR = join(castroHome, "agent");
// Castro pins pi, so pi's "new version available" notice would only mislead.
process.env.PI_SKIP_VERSION_CHECK = "1";
process.env.PI_CODING_AGENT = "true";
process.env.AI_AGENT = "pi";

// Imported after the environment is set, in case pi reads it while loading.
const { main } = await import("@earendil-works/pi-coding-agent");
const { herdrReporter } = await import("./herdr-reporter.ts");
const { experimentAids } = await import("./experiment-aids.ts");

await main(process.argv.slice(2), {
	extensionFactories: [
		{ name: "castro-herdr", factory: herdrReporter },
		{ name: "castro-experiment-aids", factory: experimentAids },
	],
});
