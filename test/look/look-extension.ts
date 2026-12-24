// The model of the pictures of Castro's terminal UI (look.ts), loaded into the built castro with -e: it answers with a
// scene's replies, thinking, text and tool calls, streamed as fast as a model's.
//   CASTRO_LOOK_SCRIPT  a JSON file of LookReply, one for each request
import { readFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { LookReply } from "./stage.ts";

export default function lookExtension(pi: ExtensionAPI): void {
	const path = process.env.CASTRO_LOOK_SCRIPT;
	if (!path) return;
	// pi loads its extensions again as it replaces the session; the script goes on where it was.
	const global = globalThis as { castroLook?: { replies: LookReply[]; next: number } };
	global.castroLook ??= { replies: JSON.parse(readFileSync(path, "utf8")) as LookReply[], next: 0 };
	const script = global.castroLook;
	const faux = fauxProvider({
		provider: "anthropic-look",
		models: [{ id: "claude-opus-5-6", name: "Claude Opus 5.6", reasoning: true, contextWindow: 1_000_000 }],
		tokensPerSecond: Number(process.env.CASTRO_LOOK_SPEED ?? 220),
		tokenSize: { min: 1, max: 3 },
	});
	pi.registerProvider({
		...faux.provider,
		name: "Anthropic",
		auth: {
			apiKey: {
				name: "Key",
				login: async () => ({ type: "api_key", key: "look" }),
				resolve: async ({ credential }) =>
					credential?.key ? { auth: { apiKey: credential.key }, source: "stored credential" } : undefined,
			},
		},
	});
	faux.setResponses(
		script.replies.map(() => async () => {
			const reply = script.replies[script.next++];
			if (!reply) throw new Error("The scene has no more replies");
			if (reply.waitMs) await new Promise((resolve) => setTimeout(resolve, reply.waitMs));
			if (reply.error) return fauxAssistantMessage([], { stopReason: "error", errorMessage: reply.error });
			return fauxAssistantMessage(
				[
					...(reply.thinking === undefined ? [] : [fauxThinking(reply.thinking)]),
					...(reply.text === undefined ? [] : [fauxText(reply.text)]),
					...(reply.calls ?? []).map(([name, args]) => fauxToolCall(name, args)),
				],
				{ stopReason: reply.calls?.length ? "toolUse" : "stop" },
			);
		}),
	);
}
