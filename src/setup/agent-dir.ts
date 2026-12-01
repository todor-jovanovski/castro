// Castro's settings folder for pi, as pi finds it through the piConfig that names it castro.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** CASTRO_CODING_AGENT_DIR when set, as pi reads it, or ~/.castro/agent. */
export function castroAgentDir(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.CASTRO_CODING_AGENT_DIR;
	if (!configured) return join(home, ".castro", "agent");
	return configured === "~" || configured.startsWith("~/") ? join(home, configured.slice(1)) : resolve(configured);
}
