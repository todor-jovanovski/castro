import { readFileSync, writeFileSync } from "node:fs";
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

/** The system prompts the system-prompt probe recorded, one for each run, as each run's first turn saw it. */
export function systemPrompts(results: string): string[] {
	return readFileSync(results, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { probe: string; systemPrompt?: string })
		.filter((result) => result.probe === "system-prompt")
		.map((result) => result.systemPrompt ?? "");
}
