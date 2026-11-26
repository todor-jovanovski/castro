import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JsonObject } from "@earendil-works/pi-ai";
import type { CastroSandbox } from "../support/sandbox.ts";

export const TEST_EXTENSION = fileURLToPath(new URL("./test-extension.ts", import.meta.url));

/** One reply of the scripted model: text, tool calls, or both. */
export interface ScriptStep {
	text?: string;
	toolCalls?: { name: string; arguments: JsonObject }[];
}

/** The arguments and environment that make castro answer with pi's scripted test model, one step per model call. */
export function scriptedModel(
	sandbox: CastroSandbox,
	steps: ScriptStep[],
): { args: string[]; env: Record<string, string> } {
	const scriptPath = join(sandbox.root, "script.json");
	writeFileSync(scriptPath, JSON.stringify(steps));
	return {
		args: ["-e", TEST_EXTENSION, "--model", "castro-test/scripted"],
		env: { CASTRO_TEST_SCRIPT: scriptPath },
	};
}
