// The test-only extension, loaded into the built castro with -e. It imports only node builtins and the modules pi
// provides to extensions, so it runs against the bundle's own copies.
//   CASTRO_TEST_SCRIPT   a JSON file of ScriptStep, the replies of the model castro-test/scripted, or its errors
//   CASTRO_TEST_PROBE    "themes": record the themes pi loaded in its interactive mode, then quit
//                        "environment": record the variables packages read to find pi's folder, as they see them
//                        "native": record whether pi-tui finds its native helper, which reads the clipboard
//                        "system-prompt": record the system prompt of each run's first turn, as the provider sees it
// It always adds /castro-test-confirm, which waits on a confirmation dialog, and the tool castro_test_ask, which asks
// one from inside a run, without the run's signal, as a package's tool may.
//   CASTRO_TEST_RESULTS  the JSON Lines file probes record to
import { appendFileSync, readFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getNativeClipboard } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import type { ScriptStep } from "./scripted-model.ts";

export default function castroTestExtension(pi: ExtensionAPI): void {
	const scriptPath = process.env.CASTRO_TEST_SCRIPT;
	if (scriptPath) {
		// pi loads its extensions again as it replaces the session, as a handoff does; the script goes on where it was.
		const global = globalThis as { castroTestScript?: { steps: ScriptStep[]; next: number } };
		global.castroTestScript ??= { steps: JSON.parse(readFileSync(scriptPath, "utf8")) as ScriptStep[], next: 0 };
		const script = global.castroTestScript;
		const faux = fauxProvider({ provider: "castro-test", models: [{ id: "scripted", name: "Castro test script" }] });
		// A key you log in with, as a provider's API key: stored, the way scriptedModel stores one, or entered at /login.
		pi.registerProvider({
			...faux.provider,
			name: "Castro test",
			auth: {
				apiKey: {
					name: "Castro test key",
					login: async (interaction) => ({
						type: "api_key",
						key: await interaction.prompt({ type: "secret", message: "Enter the Castro test key" }),
					}),
					resolve: async ({ credential }) =>
						credential?.key ? { auth: { apiKey: credential.key }, source: "stored credential" } : undefined,
				},
			},
		});
		faux.setResponses(
			script.steps.map(() => async (_context, options, _state, model) => {
				const step = script.steps[script.next++];
				if (!step) throw new Error("No more scripted steps");
				if (step.error) {
					// As a provider reports the response a request failed with, before its answer.
					const { message, status, headers } = step.error;
					if (status !== undefined) await options?.onResponse?.({ status, headers: headers ?? {} }, model);
					return fauxAssistantMessage([], { stopReason: "error", errorMessage: message });
				}
				return fauxAssistantMessage([
					...(step.thinking === undefined ? [] : [fauxThinking(step.thinking)]),
					...(step.text === undefined ? [] : [fauxText(step.text)]),
					...(step.toolCalls ?? []).map((call) => fauxToolCall(call.name, call.arguments)),
				]);
			}),
		);
	}

	const record = (result: object) => {
		const resultsPath = process.env.CASTRO_TEST_RESULTS;
		if (!resultsPath) throw new Error("CASTRO_TEST_RESULTS is not set");
		appendFileSync(resultsPath, `${JSON.stringify(result)}\n`);
	};

	pi.registerCommand("castro-test-confirm", {
		description: "Wait on a confirmation dialog",
		handler: async (_args, ctx) => {
			await ctx.ui.confirm("Castro test", "Carry on?");
		},
	});

	pi.registerTool({
		name: "castro_test_ask",
		label: "castro_test_ask",
		description: "Asks you a question and waits for the answer",
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			const carryOn = await ctx.ui.confirm("Castro test tool", "Carry on?");
			return { content: [{ type: "text", text: carryOn ? "carry on" : "stop" }], details: undefined };
		},
	});

	if (process.env.CASTRO_TEST_PROBE === "native") {
		pi.on("session_start", () => {
			const clipboard = getNativeClipboard();
			record({ probe: "native", getImage: typeof clipboard?.getImage, getText: typeof clipboard?.getText });
		});
	}

	if (process.env.CASTRO_TEST_PROBE === "system-prompt") {
		pi.on("turn_start", (event, ctx) => {
			if (event.turnIndex === 0) record({ probe: "system-prompt", systemPrompt: ctx.getSystemPrompt() });
		});
	}

	if (process.env.CASTRO_TEST_PROBE === "environment") {
		pi.on("session_start", () => {
			const { PI_CODING_AGENT_DIR, PI_PACKAGE_DIR } = process.env;
			record({ probe: "environment", PI_CODING_AGENT_DIR, PI_PACKAGE_DIR });
		});
	}

	if (process.env.CASTRO_TEST_PROBE === "themes") {
		pi.on("session_start", (_event, ctx) => {
			record({
				probe: "themes",
				available: ctx.ui.getAllThemes().map((theme) => theme.name),
				loaded: Object.fromEntries(["dark", "light"].map((name) => [name, ctx.ui.getTheme(name) !== undefined])),
			});
			ctx.shutdown();
		});
	}
}
