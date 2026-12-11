// docker compose services, as docker compose itself reads a folder's compose file with its override, which it does only
// where docker is installed: a service only docker can run needs it anyway. Each runs as `docker compose up <service>`
// in the compose file's folder, so docker merges the file with its override as it does for you.
import { dirname } from "node:path";
import { shellLine } from "../../shell-quote.ts";
import { type Found, firstLine, found, type RunConfiguration, shown, sourceName } from "../configuration.ts";
import type { Run } from "./run-command.ts";

/** The names docker compose looks for in a folder, in its order. */
export const COMPOSE_FILES = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];

/** The run configurations of the compose file docker compose uses in a folder. */
export async function composeConfigurations(root: string, file: string, run: Run): Promise<Found> {
	const folder = dirname(file);
	const listed = await run("docker", ["compose", "config", "--services"], folder);
	if (listed.missing) return found({ problems: [`${shown(root, file)} is left out: docker is not installed`] });
	if (listed.code !== 0) {
		return found({
			problems: [`${shown(root, file)} could not be read: ${firstLine(listed.stderr) || "docker compose failed"}`],
		});
	}
	const configurations: RunConfiguration[] = listed.stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((service) => ({
			name: sourceName("compose", root, file, service),
			source: shown(root, file),
			command: shellLine(["docker", "compose", "up", service]),
			cwd: folder,
			env: {},
			after: [],
		}));
	return found({ configurations });
}
