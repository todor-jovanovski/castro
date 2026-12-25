// The agent's side of Casterm's editor (the spec's "Agent and editor"): the location line your messages carry,
// unfocused, the place in the editor that the foot shows, and the language tools. The connection over which Casterm says
// where you are lives at module level, so it outlives the extension runtime pi rebuilds on /reload and when it replaces
// the session; each runtime takes over its events. In any other terminal there is no editor to hear of, and a session
// that worked in Casterm before says once that it is closed.
import type { ExtensionAPI, ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { CastermApi, castermPlace } from "../casterm/api.ts";
import { followLocation } from "../casterm/editor.ts";
import { castermLanguages } from "../casterm/languages.ts";
import { log } from "../log.ts";
import { TOGGLE_UNFOCUSED } from "./agent-keys.ts";
import { carrySwitch } from "./carried-switches.ts";
import { registerLanguageTools } from "./language-tools.ts";
import {
	currentLine,
	type EditorState,
	LOCATION_PREFIX,
	nextLocationLine,
	statusText,
	trailingLocationLine,
} from "./location-line.ts";
import { Noted } from "./look/noted.ts";
import { EDITOR_STATUS } from "./statuses.ts";

/** The custom message a prompt template's location line rides on, since its arguments run to its end. */
const LOCATION_MESSAGE = "castro-location";
/** The session entries that keep whether the session is unfocused. */
const UNFOCUSED_ENTRY = "castro-unfocused";

/** The rule that tells the model what the location line is, in the cached part of the system prompt. */
export const LOCATION_GUIDELINE = `A user message may end with a line starting "${LOCATION_PREFIX}", which Castro adds to say where the user is in their editor: the file, line and column, the word under the cursor or the selection, and the file's errors. It holds until the next such line; "${LOCATION_PREFIX}closed", "${LOCATION_PREFIX}no file open" and "${LOCATION_PREFIX}not shared" mean there is no location to go by. Read the code it points at when the message is about it.`;

const casterm = castermPlace();

/** Where you are, how to stop following it, and what the runtime that has the session does as it changes. */
const shared: { state?: EditorState; unfollow?: () => void; changed?: () => void } = {};

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((part: { type?: string; text?: string }) => (part.type === "text" && part.text ? [part.text] : []))
		.join("");
}

/** Whether a message runs a prompt template, whose arguments run to its end, so nothing may follow them. */
function runsPromptTemplate(pi: ExtensionAPI, text: string): boolean {
	const name = /^\/(\S+)/.exec(text)?.[1];
	return !!name && pi.getCommands().some((command) => command.source === "prompt" && command.name === name);
}

export function agentAndEditor(pi: ExtensionAPI): void {
	let ui: ExtensionUIContext | undefined;
	let cwd = process.cwd();
	let unfocused = false;
	let lastSent: string | undefined;
	let templateLine: string | undefined;

	const refreshStatus = () => ui?.setStatus(EDITOR_STATUS, statusText(shared.state, unfocused, cwd));

	if (casterm) {
		registerLanguageTools(pi, castermLanguages(new CastermApi(casterm.socket)));
		pi.registerShortcut(TOGGLE_UNFOCUSED, {
			description: "Toggle unfocused, which leaves the location line out of your messages",
			handler: () => {
				unfocused = !unfocused;
				pi.appendEntry(UNFOCUSED_ENTRY, { unfocused });
				log("agent", unfocused ? "the session is unfocused" : "the session is focused again");
				refreshStatus();
			},
		});
	}
	carrySwitch(UNFOCUSED_ENTRY, () => (unfocused ? { unfocused: true } : undefined));

	pi.registerMessageRenderer(
		LOCATION_MESSAGE,
		(message) =>
			new Noted({ sign: "·", name: "In the editor", says: textOf(message.content).slice(LOCATION_PREFIX.length) }),
	);

	pi.on("session_start", (_event, ctx) => {
		shared.changed = refreshStatus;
		cwd = ctx.cwd;
		ui = ctx.mode === "tui" ? ctx.ui : undefined;
		unfocused = false;
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type === "custom" && entry.customType === UNFOCUSED_ENTRY) {
				unfocused = (entry.data as { unfocused?: boolean } | undefined)?.unfocused === true;
			}
		}
		lastSent = lastLocationLine(ctx);
		templateLine = undefined;
		if (casterm && ui) {
			shared.unfollow ??= followLocation(casterm, (state) => {
				shared.state = state;
				shared.changed?.();
			});
		}
		refreshStatus();
	});

	pi.on("session_tree", (_event, ctx) => {
		lastSent = lastLocationLine(ctx);
	});

	pi.on("session_shutdown", (event) => {
		if (shared.changed === refreshStatus) {
			ui?.setStatus(EDITOR_STATUS, undefined);
			shared.changed = undefined;
		}
		if (event.reason === "quit") shared.unfollow?.();
	});

	pi.on("input", (event, ctx) => {
		if (event.source === "extension") return;
		const line = nextLocationLine(currentLine(shared.state, unfocused, ctx.cwd), lastSent);
		if (!line) return;
		// Where you are, without the word or selection the line quotes, which come from your files.
		const { path, line: at } = shared.state?.location ?? {};
		const where = path && !unfocused ? `${path}${at ? `:${at}` : ""}` : line;
		if (runsPromptTemplate(pi, event.text)) {
			// Queued while the agent works, it waits for your next message instead.
			if (event.streamingBehavior) return;
			templateLine = line;
			log("agent", `your prompt template's message carries the location line: ${where}`);
			return;
		}
		log("agent", `your message carries the location line: ${where}`);
		return { action: "transform", text: `${event.text}\n\n${line}` };
	});

	pi.on("before_agent_start", (event) => {
		const guidelines = event.systemPromptOptions.promptGuidelines;
		// Elsewhere only a session whose messages carried one needs to know of it.
		if ((casterm || lastSent) && guidelines && !guidelines.includes(LOCATION_GUIDELINE))
			guidelines.push(LOCATION_GUIDELINE);
		const line = templateLine;
		templateLine = undefined;
		if (!line || event.messageType !== "user") return;
		return { message: { customType: LOCATION_MESSAGE, content: line, display: true } };
	});

	pi.on("message_start", (event) => {
		const { message } = event;
		if (message.role === "user") {
			const line = trailingLocationLine(textOf(message.content));
			if (line) lastSent = line;
		} else if (message.role === "custom" && message.customType === LOCATION_MESSAGE) {
			lastSent = textOf(message.content);
		}
	});
}

/** The last location line the session's current branch carried. */
function lastLocationLine(ctx: ExtensionContext): string | undefined {
	let last: string | undefined;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type === "message" && entry.message.role === "user") {
			last = trailingLocationLine(textOf(entry.message.content)) ?? last;
		} else if (entry.type === "custom_message" && entry.customType === LOCATION_MESSAGE) {
			last = textOf(entry.content);
		}
	}
	return last;
}
