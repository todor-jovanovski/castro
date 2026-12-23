// The agent's side of the editor (the spec's "Agent and editor"): the location line your messages carry, unfocused,
// the status line, what you send from the editor, the editor tools, edit, write and read through the editor server
// (ADR-0006), file links, and making the agent you message its herdr workspace's last agent. In Casterm it hears where
// you are from Casterm, and elsewhere from the editor server (ADR-0020). Either connection lives at module level, so it
// outlives the extension runtime pi rebuilds on /reload and when it replaces the session; each runtime takes over its
// events.
import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { CastermApi, castermPlace } from "../casterm/api.ts";
import { followLocation } from "../casterm/editor.ts";
import { castermLanguages } from "../casterm/languages.ts";
import { thisCastroRuntime } from "../editor/runtime.ts";
import type { HerdrUse } from "../editor/server.ts";
import { folderOnly, type Workspace, workspaceOf } from "../editor/workspace.ts";
import { findHerdrPane } from "../herdr/agent-reporting.ts";
import { HerdrApi } from "../herdr/api.ts";
import { recordLastAgent } from "../herdr/last-agents.ts";
import { log } from "../log.ts";
import { registerAgentKeys } from "./agent-keys.ts";
import { editAsker } from "./ask-before-editing.ts";
import { carrySwitch } from "./carried-switches.ts";
import { debugInterface, receiveDebugEvent } from "./debug.ts";
import { EditorLink, type SentFromEditor } from "./editor-link.ts";
import { editorServerLanguages, registerEditorTools } from "./editor-tools.ts";
import { registerFileTools } from "./file-tools.ts";
import { registerLinkRenderers } from "./link-renderers.ts";
import { PathResolver } from "./links.ts";
import {
	currentLine,
	type EditorState,
	LOCATION_PREFIX,
	nextLocationLine,
	statusText,
	trailingLocationLine,
} from "./location-line.ts";
import { registerMarkdown } from "./markdown.ts";
import { answerFromEditor } from "./proposed-edit-files.ts";
import { sentText } from "./sent.ts";

/** The custom message a prompt template's location line rides on, since its arguments run to its end. */
const LOCATION_MESSAGE = "castro-location";
/** The session entries that keep whether the session is unfocused. */
const UNFOCUSED_ENTRY = "castro-unfocused";
const STATUS = "castro-editor";

/** The rule that tells the model what the location line is, in the cached part of the system prompt. */
export const LOCATION_GUIDELINE = `A user message may end with a line starting "${LOCATION_PREFIX}", which Castro adds to say where the user is in their editor: the file, line and column, the word under the cursor or the selection, and the file's errors. It holds until the next such line; "${LOCATION_PREFIX}closed", "${LOCATION_PREFIX}no file open" and "${LOCATION_PREFIX}not shared" mean there is no location to go by. Read the code it points at when the message is about it.`;

const casterm = castermPlace();
const herdrPane = findHerdrPane();
const herdrSession = process.env.HERDR_SOCKET_PATH;

/** The herdr workspace the agent's pane is in now, which its requests use the editor server for. */
async function herdrUse(): Promise<(HerdrUse & { pane: string }) | undefined> {
	if (!herdrPane || !herdrSession) return undefined;
	try {
		const pane = await new HerdrApi(herdrSession, 2000).pane(herdrPane.paneId);
		return pane && { session: herdrSession, workspace: pane.workspace_id, pane: pane.pane_id };
	} catch {
		return undefined;
	}
}

interface Runtime {
	ui: ExtensionUIContext | undefined;
	cwd: string;
	onState(state: EditorState | undefined): void;
	onSend(sent: SentFromEditor): void;
}

/** The connection to the editor server, how to end the one to Casterm, and the runtime whose events they reach. */
const shared: { link?: EditorLink; unfollow?: () => void; runtime?: Runtime; state?: EditorState } = {};

/** Takes where you are now, or undefined while no editor says it. */
function locate(state: EditorState | undefined): void {
	shared.state = state;
	shared.runtime?.onState(state);
}

/** The agent's connection to the editor server of a folder's workspace, replacing one to another workspace's. */
export function linkFor(cwd: string, watch = false): EditorLink {
	let workspace: Workspace;
	try {
		workspace = workspaceOf(cwd);
	} catch {
		workspace = folderOnly(cwd);
	}
	if (shared.link?.workspace.root !== workspace.root) {
		void shared.link?.stop();
		if (!casterm) shared.state = undefined;
		shared.link = new EditorLink({
			workspace,
			home: homedir(),
			herdr: herdrPane && herdrSession ? { session: herdrSession, pane: herdrPane.paneId } : undefined,
			herdrUse,
			runtime: () => thisCastroRuntime(),
			// In Casterm, an editor server runs for the debugger alone.
			onState: casterm ? () => undefined : locate,
			onSend: (sent) => shared.runtime?.onSend(sent),
			onEditAnswer: answerFromEditor,
			onDebug: receiveDebugEvent,
		});
	}
	if (watch) shared.link.start();
	return shared.link;
}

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
	let unfocused = false;
	let lastSent: string | undefined;
	let templateLine: string | undefined;
	const runtime: Runtime = {
		ui: undefined,
		cwd: process.cwd(),
		onState: () => refreshStatus(),
		onSend: (sent) => receive(sent),
	};

	const refreshStatus = () => {
		const { ui } = runtime;
		if (!ui) return;
		const text = statusText(shared.state, unfocused, runtime.cwd);
		ui.setStatus(STATUS, text && ui.theme.fg(unfocused ? "warning" : "dim", text));
	};

	/** Puts what you sent from the editor into your next message, at the cursor of pi's editor. */
	const receive = (sent: SentFromEditor) => {
		const { ui } = runtime;
		if (!ui) return;
		const { reference, code } = sentText(sent, runtime.cwd);
		const what = sent.text !== undefined ? "a selection" : sent.diagnostics.length > 0 ? "errors" : "a line";
		log("agent", `put ${what} the editor sent into your next message: ${reference.split("\n")[0]}`);
		const draft = ui.getEditorText();
		ui.pasteToEditor(`${draft && !draft.endsWith("\n") ? "\n" : ""}${reference}\n`);
		if (code) ui.pasteToEditor(`${code}\n`);
	};

	registerEditorTools(pi, (ctx) =>
		casterm ? castermLanguages(new CastermApi(casterm.socket)) : editorServerLanguages(linkFor(ctx.cwd, false)),
	);
	debugInterface(pi, (ctx) => linkFor(ctx.cwd, false));
	registerFileTools(
		pi,
		(ctx) => linkFor(ctx.cwd, false),
		(ctx) => editAsker(ctx, linkFor(ctx.cwd, false)),
	);
	const resolver = new PathResolver();
	registerMarkdown(
		pi,
		() => runtime.ui,
		() => runtime.cwd,
		resolver,
	);
	registerLinkRenderers(pi, resolver);

	registerAgentKeys(pi, {
		"toggle-unfocused": () => {
			unfocused = !unfocused;
			pi.appendEntry(UNFOCUSED_ENTRY, { unfocused });
			log("agent", unfocused ? "the session is unfocused" : "the session is focused again");
			refreshStatus();
		},
	});
	carrySwitch(UNFOCUSED_ENTRY, () => (unfocused ? { unfocused: true } : undefined));

	pi.registerMessageRenderer(
		LOCATION_MESSAGE,
		(message, _options, theme) => new Text(theme.fg("dim", textOf(message.content)), 1, 0),
	);

	pi.on("session_start", (_event, ctx) => {
		shared.runtime = runtime;
		runtime.cwd = ctx.cwd;
		runtime.ui = ctx.mode === "tui" ? ctx.ui : undefined;
		unfocused = false;
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type === "custom" && entry.customType === UNFOCUSED_ENTRY) {
				unfocused = (entry.data as { unfocused?: boolean } | undefined)?.unfocused === true;
			}
		}
		lastSent = lastLocationLine(ctx);
		templateLine = undefined;
		const follows = ctx.mode === "tui";
		if (casterm && follows) shared.unfollow ??= followLocation(casterm, locate);
		linkFor(ctx.cwd, follows && !casterm).setSession(ctx.sessionManager.getSessionId());
		refreshStatus();
	});

	pi.on("session_tree", (_event, ctx) => {
		lastSent = lastLocationLine(ctx);
	});

	pi.on("session_shutdown", async (event) => {
		if (shared.runtime === runtime) {
			runtime.ui?.setStatus(STATUS, undefined);
			shared.runtime = undefined;
		}
		if (event.reason !== "quit") return;
		shared.unfollow?.();
		await shared.link?.stop();
	});

	pi.on("input", (event, ctx) => {
		if (event.source === "extension") return;
		shared.link?.messaged();
		void becomeLastAgent();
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
		if (guidelines && !guidelines.includes(LOCATION_GUIDELINE)) guidelines.push(LOCATION_GUIDELINE);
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

/** Makes this agent its herdr workspace's last agent, which the switch and what the editor sends go to. */
async function becomeLastAgent(): Promise<void> {
	const use = await herdrUse();
	if (!use) return;
	try {
		recordLastAgent({ session: use.session, workspace: use.workspace, pane: use.pane, at: Date.now() });
	} catch (error) {
		log("herdr", `could not record the agent in ${use.pane} as its workspace's last: ${(error as Error).message}`);
	}
}
