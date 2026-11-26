// Loaded with `castro -e`: the agent's editor tools, answered by Roslyn through the editor server,
// and a scripted model that calls them, so the run needs no account and no code leaves this machine.
import { readFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type Message } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { EditorClient, type LocationsResponse, type Position } from "./editor-client.ts";

const SOCKET = process.env.CASTRO_EDITOR_SOCKET ?? "/tmp/castro-exp03/editor.sock";
const SAMPLE_POSITION_FILE = "/tmp/castro-exp03/sample-position.json";

interface ToolDetails {
	ms: number;
	locations: Position[];
}

export default function (pi: ExtensionAPI): void {
	let editor: Promise<EditorClient> | undefined;
	const connected = () => (editor ??= EditorClient.connect(SOCKET));
	pi.on("session_shutdown", async () => {
		if (editor) (await editor).close();
		editor = undefined;
	});

	const positionParameters = Type.Object({
		path: Type.String({ description: "Absolute path of the file" }),
		line: Type.Integer({ minimum: 1 }),
		column: Type.Integer({ minimum: 1 }),
	});

	const register = (name: string, description: string, ask: (client: EditorClient, at: Position) => Promise<LocationsResponse>) =>
		pi.registerTool({
			name,
			label: name,
			description,
			parameters: positionParameters,
			async execute(_toolCallId, params) {
				const response = await ask(await connected(), params);
				if (response.error) throw new Error(response.error);
				const locations = response.result ?? [];
				const text = locations.length ? locations.map((l) => `${l.path}:${l.line}:${l.column}`).join("\n") : "No locations found.";
				return { content: [{ type: "text", text }], details: { ms: response.ms, locations } satisfies ToolDetails };
			},
		});
	register("editor_definition", "Where the symbol at a position is defined, from the language server", (c, at) => c.definition(at));
	register("editor_usages", "Every usage of the symbol at a position, from the language server", (c, at) => c.usages(at));

	const faux = fauxProvider({ provider: "faux-script", models: [{ id: "editor", name: "Scripted editor tool calls" }] });
	pi.registerProvider(faux.provider);
	const toolDetails = (messages: Message[]) =>
		messages.flatMap((m) => (m.role === "toolResult" ? [m.details as unknown as ToolDetails] : []));

	// Any prompt runs the same script: usages of the sample symbol, then the definition at its first usage.
	pi.on("before_agent_start", () => {
		const symbol = JSON.parse(readFileSync(SAMPLE_POSITION_FILE, "utf8")) as Position;
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("editor_usages", { ...symbol })),
			(context) => {
				const first = toolDetails(context.messages).at(-1)?.locations[0];
				if (!first) return fauxAssistantMessage("editor_usages found nothing.");
				return fauxAssistantMessage(fauxToolCall("editor_definition", { ...first }));
			},
			(context) => {
				const [found, defined] = toolDetails(context.messages);
				const backToSymbol = defined?.locations.some((l) => l.path === symbol.path && l.line === symbol.line);
				return fauxAssistantMessage(
					`editor_usages: ${found?.locations.length} locations in ${Math.round(found?.ms ?? 0)} ms. ` +
						`editor_definition at the first usage: ${defined?.locations.length} location in ${Math.round(defined?.ms ?? 0)} ms, ` +
						`${backToSymbol ? "back at the symbol" : "somewhere else"}.`,
				);
			},
		]);
	});
}
