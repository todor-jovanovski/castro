import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * A model that slowly echoes the prompt, so the experiment can watch working and idle without an account,
 * and an /ask command that opens a dialog, to watch blocked.
 */
export function experimentAids(pi: ExtensionAPI): void {
	const faux = fauxProvider({
		provider: "faux",
		models: [{ id: "echo", name: "Faux echo" }],
		tokensPerSecond: 8,
	});
	pi.registerProvider(faux.provider);

	pi.on("before_agent_start", (event) => {
		if (event.messageType !== "user") return;
		faux.appendResponses([fauxAssistantMessage(`You said: ${event.prompt}. This reply streams slowly on purpose.`)]);
	});

	pi.registerCommand("ask", {
		description: "Open a confirm dialog (Castro experiment 4)",
		handler: async (_args, ctx) => {
			const yes = await ctx.ui.confirm("Castro experiment", "Does herdr show this agent as blocked?");
			ctx.ui.notify(yes ? "confirmed" : "declined", "info");
		},
	});
}
