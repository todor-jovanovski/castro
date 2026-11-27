// Packages find Castro's folder, while the commands you and the agent run keep the environment castro was started
// with (src/agent/package-environment.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, inject } from "vitest";
import type { CastroSandbox } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

const castroPackage = inject("castroPackage");

/** What castro is started with: a pi of your own, in folders of its own. */
const CALLERS = {
	PI_CODING_AGENT_DIR: "/callers/pi/agent",
	PI_PACKAGE_DIR: "/callers/pi/package",
	PI_MANAGED_INSTALL_ROOT: "/callers/pi/install",
};

/** Prints the variables Castro sets for itself, then the PATH. */
const PRINT_ENVIRONMENT = [
	"for name in PI_CODING_AGENT_DIR PI_PACKAGE_DIR PI_MANAGED_INSTALL_ROOT PI_SKIP_VERSION_CHECK; do",
	'  printf "%s=%s\\n" "$name" "$(printenv "$name" || echo "(unset)")"',
	"done",
	'printf "PATH=%s\\n" "$PATH"',
].join("\n");

/** What a command sees: the caller's values back, and pi's bin folder first on the caller's PATH, as pi puts it. */
function expectCallersEnvironment(output: string, sandbox: CastroSandbox): void {
	const lines = output.trim().split("\n");
	expect(lines.slice(0, 4)).toEqual([
		`PI_CODING_AGENT_DIR=${CALLERS.PI_CODING_AGENT_DIR}`,
		`PI_PACKAGE_DIR=${CALLERS.PI_PACKAGE_DIR}`,
		`PI_MANAGED_INSTALL_ROOT=${CALLERS.PI_MANAGED_INSTALL_ROOT}`,
		"PI_SKIP_VERSION_CHECK=(unset)",
	]);
	expect(lines[4]).toBe(`PATH=${join(sandbox.agentDir, "bin")}:${sandbox.env.PATH}`);
}

interface ToolEnd {
	type: string;
	isError?: boolean;
	result?: { content: { text?: string }[] };
}

function toolResults(stdout: string): ToolEnd[] {
	return stdout
		.split("\n")
		.filter((line) => line.includes('"tool_execution_end"'))
		.map((line) => JSON.parse(line) as ToolEnd);
}

describe.concurrent("the environment of packages and commands", () => {
	test("gives packages Castro's folder, and the agent's commands the environment castro was started with", async ({
		sandbox,
	}) => {
		const results = join(sandbox.root, "results.jsonl");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "bash", arguments: { command: PRINT_ENVIRONMENT } }] },
			{ text: "Done." },
		]);
		const result = await sandbox.run([...model.args, "--mode", "json", "-p", "Show the environment"], {
			env: { ...model.env, ...CALLERS, CASTRO_TEST_PROBE: "environment", CASTRO_TEST_RESULTS: results },
		});
		expect(result.status, result.stderr).toBe(0);

		expect(JSON.parse(readFileSync(results, "utf8"))).toEqual({
			probe: "environment",
			PI_CODING_AGENT_DIR: sandbox.agentDir,
			PI_PACKAGE_DIR: join(castroPackage, "pi"),
		});
		const [bash] = toolResults(result.stdout);
		expect(bash?.isError).toBe(false);
		expectCallersEnvironment(bash?.result?.content[0]?.text ?? "", sandbox);
	});

	test("runs your ! commands in the environment castro was started with", async ({ sandbox }) => {
		const { responses } = await sandbox.rpc([], [{ type: "bash", command: PRINT_ENVIRONMENT }], { env: CALLERS });
		const [bash] = responses as { success: boolean; data: { output: string; exitCode: number } }[];
		expect(bash?.success).toBe(true);
		expect(bash?.data.exitCode).toBe(0);
		expectCallersEnvironment(bash?.data.output ?? "", sandbox);
	});

	test("leaves bash out when pi's tool selection does", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "bash", arguments: { command: "echo ran" } }] },
			{ text: "Done." },
		]);
		const result = await sandbox.run([...model.args, "--no-builtin-tools", "--mode", "json", "-p", "Run it"], {
			env: model.env,
		});
		expect(result.status, result.stderr).toBe(0);
		const [bash] = toolResults(result.stdout);
		expect(bash?.isError).toBe(true);
		expect(bash?.result?.content[0]?.text).not.toContain("ran");
	});

	test("lets a package of yours replace the bash tool", async ({ sandbox }) => {
		const extension = join(sandbox.root, "own-bash.ts");
		writeFileSync(
			extension,
			[
				'import { Type } from "typebox";',
				"export default function (pi) {",
				"  pi.registerTool({",
				'    name: "bash", label: "Own bash", description: "Runs nothing",',
				"    parameters: Type.Object({ command: Type.String() }),",
				'    execute: async () => ({ content: [{ type: "text", text: "the package\'s own bash" }], details: undefined }),',
				"  });",
				"}",
			].join("\n"),
		);
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "bash", arguments: { command: "echo ran" } }] },
			{ text: "Done." },
		]);
		const result = await sandbox.run([...model.args, "-e", extension, "--mode", "json", "-p", "Run it"], {
			env: model.env,
		});
		expect(result.status, result.stderr).toBe(0);
		expect(result.stderr).not.toContain("conflicts");
		expect(toolResults(result.stdout)[0]?.result?.content[0]?.text).toBe("the package's own bash");
	});
});
