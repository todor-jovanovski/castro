// vitest global setup for end-to-end tests: fails the run if it changed your own herdr plugin registry, which every
// herdr session of yours reads. Each test's herdr runs under a throwaway home folder so that this never happens.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export default function setup(): () => void {
	const registry = join(homedir(), ".config", "herdr", "plugins.json");
	const read = () => {
		try {
			return readFileSync(registry, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		}
	};
	const before = read();
	return () => {
		if (read() !== before) {
			throw new Error(`The end-to-end tests changed your herdr plugin registry, ${registry}; restore it by hand`);
		}
	};
}
