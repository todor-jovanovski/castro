// The test-only extension, loaded into the built castro with -e. It imports only node builtins and the modules pi
// provides to extensions, so it runs against the bundle's own copies.
//   CASTRO_TEST_SCRIPT   a JSON file of ScriptStep, the replies of the model castro-test/scripted
//   CASTRO_TEST_PROBE    "themes": record the themes pi loaded in its interactive mode, then quit
//                        "environment": record the variables packages read to find pi's folder, as they see them
// It always adds /castro-test-confirm, which waits on a confirmation dialog.
//   CASTRO_TEST_RESULTS  the JSON Lines file probes record to
import { appendFileSync, readFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ScriptStep } from "./scripted-model.ts";

export default function castroTestExtension(pi: ExtensionAPI): void {
	const scriptPath = process.env.CASTRO_TEST_SCRIPT;
	if (scriptPath) {
		const steps = JSON.parse(readFileSync(scriptPath, "utf8")) as ScriptStep[];
		const faux = fauxProvider({ provider: "castro-test", models: [{ id: "scripted", name: "Castro test script" }] });
		pi.registerProvider(faux.provider);
		faux.setResponses(
			steps.map((step) =>
				fauxAssistantMessage([
					...(step.text === undefined ? [] : [fauxText(step.text)]),
					...(step.toolCalls ?? []).map((call) => fauxToolCall(call.name, call.arguments)),
				]),
			),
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
