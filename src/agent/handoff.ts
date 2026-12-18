// Handoffs in the agent (ADR-0005; the spec's "Context renewal"): as a run ends past the handoff threshold, on /handoff,
// and just before an idle session's prompt cache expires, the agent writes its handoff in one turn you see, Castro adds
// the facts it collected, and a continued session starts in the same pane and process, from the task state, the
// handoff and your last exchange. pi lets only a command start a session, so an automatic handoff sends /handoff as a
// message, which pi runs. Esc during the handoff's turn cancels it, and a message you send meanwhile goes to the
// continued session, or back into the message editor if there is none. A background command's end waits for it too.
// Moving a session with a large context to another account hands off too, and the continued session goes on with the
// account; a switch whose handoff does not happen moves this session itself. A session stopped by its account's limit,
// and moved to another account, hands off on the new one, and its continued session carries the work on at once.
// The questions Castro asks once a run ends, as the finishing dialog, never hold a handoff: they are asked after it,
// and one open as a handoff starts is set aside and asked again in the continued session.
// Compaction stays as the safety net for a run that overflows, its summary built from the task state.
// What must outlive the runtime pi rebuilds as it replaces the session lives at module level.
import { type AssistantMessage, getPromptCacheTtlMs, type ImageContent, type UserMessage } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { writeFileAtomically } from "../atomic-write.ts";
import { ensureProjectDir } from "../editor/workspace.ts";
import { type AfterRunQuestion, AfterRunQuestions } from "../handoffs/after-run.ts";
import {
	carryOnPrompt,
	compactionSummary,
	continuedMessage,
	cutMiddle,
	EXCHANGE_TOKEN_CAP,
	effectiveThreshold,
	type HandoffReason,
	type HandoffSource,
	handoffFromAnswer,
	handoffPrompt,
	idleHandoffDue,
	idleHandoffTimes,
	renderHandoffFile,
	tokensText,
	worthRenewing,
} from "../handoffs/handoff.ts";
import { handoffFile } from "../handoffs/handoff-file.ts";
import { shortSessionId } from "../history/briefing.ts";
import { CARRY_ON_MESSAGE, HANDOFF_ENTRY, HANDOFF_MESSAGE, HANDOFF_REQUEST, TASK_ENTRY } from "../history/entries.ts";
import { digestOf, factsText, textOf } from "../history/session-facts.ts";
import { log } from "../log.ts";
import { DEFAULT_SETTINGS, ensureSettingsFile, readSettings, type Settings, settingsFile } from "../settings.ts";
import { setModelOnceKnown } from "./accounts/set-model.ts";
import { backgroundCommands } from "./background-tools.ts";
import { carriedSwitches } from "./carried-switches.ts";
import { limitsModel, type Model } from "./routed-model.ts";
import { taskSession } from "./task-session.ts";

type Phase = "idle" | "queued" | "turn" | "switching";

interface HeldMessage {
	text: string;
	images?: ImageContent[];
}

interface RequestDetails {
	reason: HandoffReason;
	tokens?: number;
	account?: string;
	limit?: string;
}

export interface HandoffMessageDetails {
	from: string;
	reason: HandoffReason;
	tokens?: number;
	file?: string;
	account?: string;
	limit?: string;
}

/** The message that starts the run that carries the work on after an account's limit stopped it. */
export interface CarryOnDetails {
	limit: string;
	account: string;
}

/**
 * What a handoff Castro starts itself is for: why; for a switch, the model and account the continued session takes; and
 * after a limit, what the account the session moved from hit, and the account it moved to, on which it is written.
 */
interface HandoffRequest {
	reason: HandoffReason;
	awayMinutes?: number;
	switchTo?: { model: Model; account: string };
	limit?: { text: string; account: string };
}

const shared: {
	pi?: ExtensionAPI;
	ctx?: ExtensionContext;
	settings: Settings;
	/** The problems of the settings file Castro last warned of, so each is told once. */
	warned: string;
	phase: Phase;
	/** What the next /handoff is for, when Castro sends it; you typing it asks for one. */
	next?: HandoffRequest;
	/** Messages you sent during the handoff's turn, for the continued session. */
	held: HeldMessage[];
	/** Whether the handoff's turn was stopped, as with Esc. */
	turnAborted: boolean;
	/** Whether the agent is quitting, which ends a handoff under way. */
	quitting: boolean;
	/** The open dialogs, during which no handoff starts on its own, unless each is a question after the run. */
	dialogs: number;
	/** The questions after a run, which carry on into the continued session. */
	questions: AfterRunQuestions<ExtensionContext>;
	idle: { timer?: NodeJS.Timeout; requestAt?: number; settledAt?: number; expiry?: number };
} = {
	settings: DEFAULT_SETTINGS,
	warned: "",
	phase: "idle",
	held: [],
	turnAborted: false,
	quitting: false,
	dialogs: 0,
	questions: new AfterRunQuestions<ExtensionContext>({
		// Set aside by a handoff that has ended already, as one that failed at once, it is asked again now.
		returned: () => {
			if (shared.ctx) askWaiting(shared.ctx);
		},
		failed: (error) => log("handoff", `a question after the run failed: ${error.message}`),
	}),
	idle: {},
};

const endListeners = new Set<() => void>();

/**
 * Asks a question once the run that just ended has handed off, or once it is clear it does not: a question needs no
 * model, while a handoff reads the prompt cache, which may expire before you answer. Called as the run settles, from a
 * handler of agent_settled, which Castro's handoffs come after.
 */
export function askAfterRun(question: AfterRunQuestion<ExtensionContext>): void {
	shared.questions.add(question);
}

/** Asks the questions left for after the run, once no handoff is on its way and nothing else is to run first. */
function askWaiting(ctx: ExtensionContext): void {
	if (shared.questions.waiting === 0 || shared.phase !== "idle" || shared.next || shared.quitting) return;
	if (ctx.mode !== "tui" || !ctx.isIdle() || ctx.hasPendingMessages()) return;
	shared.questions.askWaiting(ctx);
}

/** Whether a handoff's turn runs, or the continued session is starting, during which messages wait for it. */
export function handoffUnderWay(): boolean {
	return shared.phase === "turn" || shared.phase === "switching";
}

/** Calls back as a handoff ends, whether the continued session started or this one goes on; returns how to stop. */
export function onHandoffEnd(listener: () => void): () => void {
	endListeners.add(listener);
	return () => endListeners.delete(listener);
}

/** Ends a handoff; the questions left for after the run are asked in the session that goes on, given as ctx. */
function ended(ctx?: ExtensionContext): void {
	shared.phase = "idle";
	for (const listener of endListeners) listener();
	if (ctx) askWaiting(ctx);
}

/** The threshold the footer's context meter measures against, while handoffs are automatic. */
export function handoffLimit(contextWindow: number | undefined): number | undefined {
	const { automatic, threshold } = shared.settings.handoff;
	return automatic ? effectiveThreshold(threshold, contextWindow) : undefined;
}

function readTheSettings(ctx: ExtensionContext): void {
	if (ctx.mode === "tui") ensureSettingsFile();
	const { settings, problems } = readSettings();
	shared.settings = settings;
	const told = problems.join("\n");
	if (told === shared.warned) return;
	shared.warned = told;
	if (!told) return;
	log("settings", `${settingsFile()}: ${problems.join("; ")}`);
	if (ctx.hasUI) ctx.ui.notify(`${settingsFile()}:\n${told}`, "warning");
}

/** Whether the run that just settled left the context past the threshold, for a handoff on its own. */
function pastThreshold(ctx: ExtensionContext): boolean {
	const usage = ctx.getContextUsage();
	if (!usage || usage.tokens === null) return false;
	const limit = handoffLimit(usage.contextWindow);
	if (limit === undefined || usage.tokens < limit) return false;
	const branch = ctx.sessionManager.getBranch();
	const last = lastAssistant(branch, 0);
	// A failed run is yours to retry, in the session as it is.
	return last?.stopReason !== "error";
}

function lastAssistant(branch: readonly SessionEntry[], from: number): AssistantMessage | undefined {
	for (let index = branch.length - 1; index >= from; index--) {
		const entry = branch[index];
		if (entry?.type === "message" && entry.message.role === "assistant") return entry.message;
	}
	return undefined;
}

/**
 * Sends /handoff for a handoff Castro starts itself, when the session is idle, nothing but a question after the run
 * waits on you and no other is on its way; says whether it did.
 */
function dispatch(request: HandoffRequest): boolean {
	const { pi, ctx } = shared;
	if (!pi || !ctx || shared.phase !== "idle" || shared.next || ctx.mode !== "tui") return false;
	if (!ctx.isIdle() || ctx.hasPendingMessages() || shared.dialogs > shared.questions.open) return false;
	shared.next = request;
	const why =
		request.reason === "idle"
			? "before an idle session's cache expires"
			: request.reason === "switch"
				? `to move to ${request.switchTo?.account}`
				: request.reason === "limit"
					? `as ${request.limit?.text}, to move to ${request.limit?.account}`
					: "past the threshold";
	log("handoff", `handing off on its own, ${why}`);
	pi.sendUserMessage("/handoff", { expandPromptTemplates: true });
	return true;
}

/**
 * Whether moving the session to another account hands off: while handoffs are automatic, when its context is worth
 * renewing before the prompt cache a switch loses, as before an idle session's cache expires.
 */
export function switchHandsOff(ctx: ExtensionContext): boolean {
	const { automatic, threshold, idleThreshold } = shared.settings.handoff;
	const usage = ctx.getContextUsage();
	if (!automatic || ctx.mode !== "tui" || !usage || usage.tokens === null) return false;
	return worthRenewing({
		tokens: usage.tokens,
		idleThreshold,
		threshold: effectiveThreshold(threshold, usage.contextWindow),
	});
}

/** Hands off to a continued session on another account's model; says whether the handoff could start now. */
export function handOffToAccount(model: Model, account: string): boolean {
	return dispatch({ reason: "switch", switchTo: { model, account } });
}

/**
 * Hands off a session that stopped in the middle of its work at a limit, and moved to another account, which writes the
 * handoff; its continued session carries the work on. Says whether the handoff could start now.
 */
export function handOffAfterLimit(limit: string, account: string): boolean {
	return dispatch({ reason: "limit", limit: { text: limit, account } });
}

function disarmIdle(): void {
	clearTimeout(shared.idle.timer);
	shared.idle.timer = undefined;
}

/** Arms the idle handoff for just before the prompt cache the last request wrote expires, unless it is kept warm. */
function armIdle(ctx: ExtensionContext): void {
	disarmIdle();
	const { requestAt } = shared.idle;
	const model = limitsModel(ctx);
	if (!shared.settings.handoff.automatic || ctx.mode !== "tui" || requestAt === undefined || !model) return;
	// pi asks for the cache's retention only through PI_CACHE_RETENTION, which pi-ai reads itself.
	const ttl = getPromptCacheTtlMs(model, undefined);
	if (ttl === undefined) return;
	const { expiry, due } = idleHandoffTimes(requestAt, ttl);
	shared.idle.expiry = expiry;
	shared.idle.timer = setTimeout(idleExpiring, Math.max(0, due - Date.now()));
	shared.idle.timer.unref();
}

/** The prompt cache of an idle session is about to expire, as pi stopped keeping it warm: hand off while it reads. */
function idleExpiring(): void {
	shared.idle.timer = undefined;
	const { ctx } = shared;
	const { expiry, settledAt } = shared.idle;
	const now = Date.now();
	const usage = ctx?.getContextUsage();
	if (!ctx || expiry === undefined || settledAt === undefined || !usage || usage.tokens === null) return;
	const { idleThreshold, threshold } = shared.settings.handoff;
	const due = idleHandoffDue({
		now,
		expiry,
		settledAt,
		tokens: usage.tokens,
		idleThreshold,
		threshold: effectiveThreshold(threshold, usage.contextWindow),
		typing: ctx.ui.getEditorText().trim() !== "",
	});
	if (due) dispatch({ reason: "idle", awayMinutes: Math.round((now - settledAt) / 60_000) });
}

/** Your last message and the agent's last answer before the handoff's turn, if there were any. */
function lastExchange(
	branch: readonly SessionEntry[],
	before: number,
): { user?: UserMessage; answer?: AssistantMessage } {
	let answer: AssistantMessage | undefined;
	for (let index = before - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry?.type !== "message") continue;
		const { message } = entry;
		if (message.role === "assistant" && !answer && textOf(message.content).trim()) answer = message;
		if (message.role === "user") return { user: message, answer };
	}
	return { answer };
}

/** The held messages as one, which the continued session's first run answers. */
function mergedHeld(held: readonly HeldMessage[]): string | (ImageContent | { type: "text"; text: string })[] {
	const text = held.map((message) => message.text).join("\n\n");
	const images = held.flatMap((message) => message.images ?? []);
	return images.length > 0 ? [{ type: "text", text }, ...images] : text;
}

/**
 * Puts the messages held during a handoff that did not happen back into the message editor, before what you typed
 * since, as pi does with a message queued for a run you stop, so you send them as they are or change them first.
 */
function restoreHeld(ctx: ExtensionContext): void {
	const held = shared.held.splice(0);
	if (held.length === 0) return;
	if (held.some((message) => message.images?.length)) log("handoff", "the images of a held message were not restored");
	const draft = ctx.ui.getEditorText();
	ctx.ui.setEditorText([...held.map((message) => message.text), draft].filter(Boolean).join("\n\n"));
}

const ZERO_USAGE: AssistantMessage["usage"] = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

async function handOff(pi: ExtensionAPI, ctx: ExtensionCommandContext, args: string): Promise<void> {
	const asked = shared.next;
	shared.next = undefined;
	if (ctx.mode !== "tui") {
		ctx.ui.notify("Only an agent in a terminal hands off.", "warning");
		return;
	}
	if (shared.phase !== "idle") {
		ctx.ui.notify("This session is handing off already.", "info");
		return;
	}
	const model = ctx.model;
	if (!model) {
		ctx.ui.notify("No model is chosen to write the handoff.", "warning");
		askWaiting(ctx);
		return;
	}
	const switchTo = asked?.switchTo;
	const limit = asked?.limit;
	const account = switchTo?.account ?? limit?.account;
	// The continued session goes on with the model it had, or the one of the account it moves to.
	const nextModel = switchTo?.model ?? model;
	/**
	 * Moves this session to the account a switch was for, when its handoff does not happen; says how it goes on, as after
	 * a limit, when it is on its new account already, and waits for you to carry the work on.
	 */
	const goesOn = async (): Promise<string> => {
		if (limit) return `this session goes on with ${limit.account}; send a message to carry the work on`;
		if (!switchTo || shared.pi !== pi) return "this session goes on";
		const moved = await setModelOnceKnown(pi, ctx.modelRegistry, switchTo.model);
		return moved ? `this session goes on with ${switchTo.account}` : "this session goes on";
	};
	shared.phase = "queued";
	let switched = false;
	try {
		// Handoffs come only between runs; the handoff's turn starts in the same tick as the session is found idle.
		if (!ctx.isIdle()) ctx.ui.notify("Hands off once this run ends.", "info");
		while (!ctx.isIdle()) {
			await ctx.waitForIdle();
			if (shared.quitting || shared.pi !== pi) return;
		}
		// A question after the run needs no model, so it waits for the continued session rather than hold the handoff.
		shared.questions.setAside();
		const reason = asked?.reason ?? "asked";
		const focus = args.trim() || undefined;
		const usage = ctx.getContextUsage();
		const tokens = usage?.tokens ?? undefined;
		const task = taskSession.current();
		const source: HandoffSource = {
			id: ctx.sessionManager.getSessionId(),
			file: ctx.sessionManager.getSessionFile(),
			reason,
			tokens,
			task: task?.name,
			focus,
			account,
			limit: limit?.text,
		};
		shared.phase = "turn";
		shared.turnAborted = false;
		shared.held = [];
		ctx.ui.setWorkingMessage("Handing off…");
		pi.sendMessage<RequestDetails>(
			{
				customType: HANDOFF_REQUEST,
				content: handoffPrompt({
					reason,
					tokens,
					threshold: handoffLimit(usage?.contextWindow) ?? shared.settings.handoff.threshold,
					awayMinutes: asked?.awayMinutes,
					account,
					limit: limit?.text,
					focus,
					hasTask: !!task,
				}),
				display: true,
				details: { reason, tokens, account, limit: limit?.text },
			},
			{ triggerTurn: true },
		);
		await ctx.waitForIdle();
		if (shared.quitting || shared.pi !== pi) return;
		ctx.ui.setWorkingMessage();

		const branch = ctx.sessionManager.getBranch();
		const at = branch.findLastIndex((entry) => entry.type === "custom_message" && entry.customType === HANDOFF_REQUEST);
		const answer = at === -1 ? undefined : lastAssistant(branch, at + 1);
		const written =
			answer && answer.stopReason !== "aborted" && answer.stopReason !== "error" ? textOf(answer.content).trim() : "";
		if (shared.turnAborted || answer?.stopReason === "aborted" || !written) {
			const why =
				shared.turnAborted || answer?.stopReason === "aborted"
					? "The handoff was cancelled"
					: `The handoff failed: ${answer?.errorMessage ?? "the agent wrote no handoff"}`;
			log("handoff", why);
			ctx.ui.notify(`${why}; ${await goesOn()}.`, shared.turnAborted ? "info" : "warning");
			ended(ctx);
			shared.idle.settledAt = Date.now();
			armIdle(ctx);
			restoreHeld(ctx);
			return;
		}

		const handoff = handoffFromAnswer(written, source.id);
		const digest = digestOf(ctx.sessionManager.getEntries());
		const facts = factsText(digest.facts, ctx.cwd);
		const { user, answer: last } = lastExchange(branch, at);
		const rest = `the whole of it is in session ${shortSessionId(source.id)}`;
		const userText = user ? cutMiddle(textOf(user.content), EXCHANGE_TOKEN_CAP, rest).text : "";
		const images = user && Array.isArray(user.content) && user.content.some((part) => part.type === "image");
		const answerText = last ? cutMiddle(textOf(last.content), EXCHANGE_TOKEN_CAP, rest).text : "";
		const exchange = { user: !!user, answer: !!last };

		let file: string | undefined;
		const workspace = taskSession.workspace;
		if (workspace) {
			try {
				file = handoffFile(ensureProjectDir(workspace), source.id);
				writeFileAtomically(file, renderHandoffFile(source, handoff, facts, Date.now()));
			} catch (error) {
				log("handoff", `could not keep the handoff: ${(error as Error).message}`);
				file = undefined;
			}
		}
		pi.appendEntry(HANDOFF_ENTRY, { reason, file });
		const title = ctx.sessionManager.getSessionName() ?? digest.prompt;
		const thinking = pi.getThinkingLevel();
		log("handoff", `${source.id} hands off (${reason}${tokens === undefined ? "" : `, ${tokensText(tokens)} tokens`})`);

		shared.phase = "switching";
		// Taken now, from this session's runtime, which pi replaces with the continued session's.
		const switches = carriedSwitches();
		const result = await ctx.newSession({
			parentSession: source.file,
			setup: async (sessionManager) => {
				// Before the continued session starts, which then hears of their ends.
				backgroundCommands().handOver(source.id, sessionManager.getSessionId());
				if (title) sessionManager.appendSessionInfo(title);
				if (task) sessionManager.appendCustomEntry(TASK_ENTRY, { id: task.id, project: task.project, name: task.name });
				for (const { customType, data } of switches) sessionManager.appendCustomEntry(customType, data);
				sessionManager.appendCustomMessageEntry<HandoffMessageDetails>(
					HANDOFF_MESSAGE,
					continuedMessage(source, handoff, facts, exchange),
					true,
					{ from: source.id, reason, tokens, file, account, limit: limit?.text },
				);
				if (user) {
					const note = images ? "\n\n[An image was attached, which the session carried on from keeps.]" : "";
					sessionManager.appendMessage({ role: "user", content: `${userText}${note}`, timestamp: Date.now() });
				}
				// Its text alone, under the model that wrote it, with no usage, which would count the whole context again,
				// and no response id, from which a provider would carry on its own thread of this session.
				if (last) {
					sessionManager.appendMessage({
						role: "assistant",
						content: [{ type: "text", text: answerText }],
						api: last.api,
						provider: last.provider,
						model: last.model,
						usage: ZERO_USAGE,
						stopReason: "stop",
						timestamp: Date.now(),
					});
				}
			},
			withSession: async (next) => {
				switched = true;
				// The model and thinking level carry on before anything starts a run in the continued session.
				const nextPi = shared.pi;
				if (nextPi && (next.model?.provider !== nextModel.provider || next.model?.id !== nextModel.id)) {
					const moved = await setModelOnceKnown(nextPi, next.modelRegistry, nextModel);
					if (!moved && switchTo) {
						log("handoff", `the continued session could not move to ${switchTo.account}`);
						shared.ctx?.ui.notify(`The continued session could not move to ${switchTo.account}.`, "warning");
					}
				}
				if (nextPi && nextPi.getThinkingLevel() !== thinking) nextPi.setThinkingLevel(thinking);
				ended();
				const held = shared.held.splice(0);
				// The questions left for after the run are asked now, or after the run a held message or a limit starts.
				if (!limit && held.length === 0) askWaiting(next);
				// Stopped in the middle of the work, the continued session carries it on at once.
				if (nextPi && limit) {
					nextPi.sendMessage<CarryOnDetails>(
						{
							customType: CARRY_ON_MESSAGE,
							content: carryOnPrompt(limit.text, limit.account, true),
							display: true,
							details: { limit: limit.text, account: limit.account },
						},
						{ triggerTurn: true },
					);
				}
				if (held.length > 0) {
					void next.sendUserMessage(mergedHeld(held), { deliverAs: "followUp" }).catch((error: Error) => {
						log("handoff", `could not send the held messages: ${error.message}`);
					});
				}
			},
		});
		if (result.cancelled) {
			log("handoff", "another extension kept the session, so it did not hand off");
			ctx.ui.notify(`Another extension kept this session, so ${await goesOn()}.`, "warning");
			ended(ctx);
			restoreHeld(ctx);
		}
	} catch (error) {
		log("handoff", `handing off failed: ${(error as Error).message}`);
		if (!switched && shared.pi === pi) {
			const how = switchTo || limit ? `; ${await goesOn()}` : "";
			ctx.ui.notify(`Handing off failed: ${(error as Error).message}${how}`, "error");
		}
	} finally {
		// The paths above that end the handoff themselves leave it idle; any other, as an error, ends it here.
		if (!switched && (shared.phase as Phase) !== "idle") {
			const stays = shared.pi === pi && !shared.quitting;
			ended(stays ? ctx : undefined);
			if (stays) restoreHeld(ctx);
		}
	}
}

/** Why a session hands off, as its handoff's turn and the continued session show it. */
function whyText(reason: HandoffReason, tokens: number | undefined, account?: string, limit?: string): string {
	switch (reason) {
		case "threshold":
			return `${tokens === undefined ? "" : `at ${tokensText(tokens)} tokens, `}past the threshold`;
		case "asked":
			return "as you asked";
		case "idle":
			return "while you were away, before the prompt cache expired";
		case "switch":
			return `to move to ${account ?? "another account"}`;
		case "limit":
			return `as ${limit ?? "its account hit a limit"}, to move to ${account ?? "another account"}`;
	}
}

export function handoffs(pi: ExtensionAPI): void {
	pi.registerMessageRenderer<RequestDetails>(HANDOFF_REQUEST, (message, options, theme) => {
		const details = message.details;
		const head = `${theme.fg("accent", "◆")} ${theme.fg("text", "Handing off…")}${details ? ` ${theme.fg("dim", whyText(details.reason, details.tokens, details.account, details.limit))}` : ""}`;
		return new Text(options.expanded ? `${head}\n${theme.fg("dim", textOf(message.content))}` : head, 1, 0);
	});
	pi.registerMessageRenderer<HandoffMessageDetails>(HANDOFF_MESSAGE, (message, options, theme) => {
		const details = message.details;
		const from = details ? ` from ${shortSessionId(details.from)}` : "";
		const why = details
			? ` ${theme.fg("dim", `· handed off ${whyText(details.reason, details.tokens, details.account, details.limit)}`)}`
			: "";
		const head = `${theme.fg("accent", "◆")} ${theme.fg("muted", `handoff${from}`)}${why}`;
		return new Text(options.expanded ? `${head}\n${theme.fg("dim", textOf(message.content))}` : head, 1, 0);
	});
	pi.registerMessageRenderer<CarryOnDetails>(CARRY_ON_MESSAGE, (message, _options, theme) => {
		const details = message.details;
		const why = details ? theme.fg("dim", ` with ${details.account}, after ${details.limit}`) : "";
		return new Text(`${theme.fg("accent", "◆")} ${theme.fg("muted", "carries the work on")}${why}`, 1, 0);
	});

	pi.registerCommand("handoff", {
		description: "Hand off to a continued session now; /handoff <focus> tells it what to focus on",
		handler: (args, ctx) => handOff(pi, ctx, args),
	});

	pi.on("session_start", (_event, ctx) => {
		shared.pi = pi;
		shared.ctx = ctx;
		shared.next = undefined;
		shared.quitting = false;
		shared.dialogs = 0;
		disarmIdle();
		shared.idle = {};
		readTheSettings(ctx);
	});

	pi.on("session_shutdown", (event) => {
		disarmIdle();
		if (event.reason === "quit") {
			shared.quitting = true;
			shared.questions.clear();
		}
		// Its context goes stale as pi replaces the session.
		if (shared.pi === pi) {
			shared.pi = undefined;
			shared.ctx = undefined;
		}
	});

	// A message you send during the handoff's turn waits for the continued session, which then answers it.
	pi.on("input", (event, ctx) => {
		disarmIdle();
		if (shared.phase !== "turn" && shared.phase !== "switching") return;
		shared.held.push({ text: event.text, images: event.images });
		if (ctx.hasUI) ctx.ui.notify("Your message goes to the continued session.", "info");
		return { action: "handled" };
	});

	pi.on("agent_start", () => disarmIdle());
	pi.on("turn_start", (event) => {
		shared.idle.requestAt = event.timestamp;
	});
	pi.on("cache_warming_decision", (event, ctx) => {
		if (event.action !== "warm" || shared.idle.settledAt === undefined) return;
		shared.idle.requestAt = Date.now();
		armIdle(ctx);
	});
	pi.on("ui_prompt_start", () => {
		shared.dialogs++;
	});
	pi.on("ui_prompt_end", () => {
		shared.dialogs = Math.max(0, shared.dialogs - 1);
	});

	// After the other extensions' handlers, as the finishing dialog's, which leave their questions for after the run.
	pi.on("agent_settled", (event, ctx) => {
		if (shared.phase === "turn") {
			shared.turnAborted ||= event.aborted;
			return;
		}
		if (shared.phase !== "idle") return;
		shared.idle.settledAt = Date.now();
		armIdle(ctx);
		const due = !event.aborted && ctx.mode === "tui" && pastThreshold(ctx);
		// Once pi has settled, on a clean stack, as /handoff replaces the session. A handoff due goes first, while the
		// prompt cache is warm, and the questions after the run wait for the continued session.
		setImmediate(() => {
			if (due && dispatch({ reason: "threshold" })) return;
			askWaiting(ctx);
		});
	});

	// Compaction, the safety net for a run that overflows, keeps the task state rather than a summary of its own.
	pi.on("session_before_compact", (event, ctx) => {
		if (event.reason === "manual") return;
		const task = taskSession.current();
		if (!task) return;
		const facts = factsText(digestOf(ctx.sessionManager.getEntries()).facts, ctx.cwd);
		log("handoff", `compacting with the task state of ${task.name} (${event.reason})`);
		return {
			compaction: {
				summary: compactionSummary(task, facts),
				firstKeptEntryId: event.preparation.firstKeptEntryId,
				tokensBefore: event.preparation.tokensBefore,
			},
		};
	});
}
