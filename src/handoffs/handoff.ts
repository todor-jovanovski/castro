// Handoffs (CONTEXT.md, "Handoff"; ADR-0005; the spec's "Context renewal"): what Castro asks the agent for in the
// handoff's turn, what it keeps of the answer, the file it keeps in the project's folder, the message a continued
// session starts with, and compaction's summary built from the task state. All of it stays lean: the agent is asked
// for at most about 1,500 tokens, an answer past twice that is cut in the middle, and so is each message of your last
// exchange past about 3,000 tokens, the whole of which stays in the session carried on from.
import { getCacheWarmingDelayMs } from "@earendil-works/pi-ai";
import { shortSessionId } from "../history/briefing.ts";
import { writeFrontMatter } from "../tasks/front-matter.ts";
import { estimateTokens, renderStateForAgent } from "../tasks/task-state.ts";
import type { Task } from "../tasks/tasks.ts";

export type HandoffReason = "threshold" | "asked" | "idle" | "switch" | "limit";

/** About how long the agent is asked to keep its handoff, in words, which is about 1,500 tokens. */
const HANDOFF_WORDS = 1000;
/** Past this an answer is cut in the middle, as the agent did not keep to what it was asked. */
export const HANDOFF_TOKEN_CAP = 3000;
/** Past this each message of your last exchange is cut in the middle. */
export const EXCHANGE_TOKEN_CAP = 3000;
/** The share of the model's window a threshold may take, leaving room for a heavy run and the handoff's turn. */
const WINDOW_SHARE = 0.75;

export const HANDOFF_HEADINGS = ["What I was doing", "Where things stand", "What comes next", "Watch out for"];

/** The threshold for a model: the setting, lowered for a window that cannot hold it with room to spare. */
export function effectiveThreshold(threshold: number, contextWindow: number | undefined): number {
	if (!contextWindow || contextWindow <= 0) return threshold;
	return Math.min(threshold, Math.floor(contextWindow * WINDOW_SHARE));
}

/** How long before the prompt cache expires an idle session hands off, at most, so its request reads the cache. */
const IDLE_MARGIN_MS = 15_000;
/**
 * How long a session must have been idle for its handoff to count as one while you were away. pi keeps a cache warm
 * for up to 30 minutes, so a cache expiring sooner after the run was not kept warm, and you may be about to come back.
 */
export const AWAY_MS = 20 * 60_000;

/**
 * When an idle session's cache, which a request wrote or a refresh renewed, expires, and when its handoff is due if pi
 * stops keeping it warm: before pi's next refresh would have come, and soon enough that the handoff's request reads it.
 */
export function idleHandoffTimes(requestAt: number, ttl: number): { expiry: number; due: number } {
	const refresh = getCacheWarmingDelayMs(ttl) ?? ttl;
	const margin = Math.min(IDLE_MARGIN_MS, Math.floor((ttl - refresh) / 2));
	return { expiry: requestAt + ttl, due: requestAt + ttl - margin };
}

export interface IdleState {
	now: number;
	/** When the cache expires. */
	expiry: number;
	/** When the session's last run settled. */
	settledAt: number;
	tokens: number;
	/** The idle handoff's size, and the threshold, which caps it. */
	idleThreshold: number;
	threshold: number;
	/** Whether you have typed into the message editor, which says you are here. */
	typing: boolean;
}

/** Whether an idle session hands off as its cache is about to expire: you are away, and its context is worth renewing. */
export function idleHandoffDue(state: IdleState): boolean {
	// Late, as after the Mac slept: the cache is gone, so handing off would cost what coming back does.
	if (state.now >= state.expiry) return false;
	if (state.now - state.settledAt < AWAY_MS || state.typing) return false;
	return worthRenewing(state);
}

/**
 * Whether a context is worth renewing in a continued session before its prompt cache is lost, as when the cache expires
 * or the session moves to another account: past the idle handoff's size, which the threshold caps.
 */
export function worthRenewing(state: { tokens: number; idleThreshold: number; threshold: number }): boolean {
	return state.tokens >= Math.min(state.idleThreshold, state.threshold);
}

/** Tokens as the footer shows them: 312k. */
export function tokensText(tokens: number): string {
	return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

export interface HandoffAsk {
	reason: HandoffReason;
	/** The context's size as the handoff began. */
	tokens?: number;
	/** The threshold it passed. */
	threshold?: number;
	/** How long you have been away, for an idle handoff. */
	awayMinutes?: number;
	/** The account the continued session goes on with, for a switch. */
	account?: string;
	/** What the account it moves from hit, for a handoff after a limit: work-claude hit its 5-hour limit. */
	limit?: string;
	/** What you asked the continued session to focus on. */
	focus?: string;
	hasTask: boolean;
}

function why(ask: HandoffAsk): string {
	switch (ask.reason) {
		case "threshold":
			return `This session's context has grown to ${ask.tokens === undefined ? "past" : tokensText(ask.tokens)} tokens, past its handoff threshold${ask.threshold === undefined ? "" : ` of ${tokensText(ask.threshold)}`}, so hand off now: the work carries on in a continued session.`;
		case "asked":
			return "The user asked to hand off now: the work carries on in a continued session.";
		case "idle":
			return `The user has been away for ${ask.awayMinutes ?? "about 30"} minutes and this session's prompt cache is about to expire, so hand off now: the work carries on in a continued session, which costs far less to come back to than this whole context.`;
		case "switch":
			return `The user moves this session to the account ${ask.account ?? "they chose"}, which would read this whole context${ask.tokens === undefined ? "" : ` of ${tokensText(ask.tokens)} tokens`} again without its prompt cache, so hand off now: the work carries on in a continued session on that account.`;
		case "limit":
			return `This session stopped in the middle of its work as ${ask.limit ?? "its account hit a limit"}. The user moves it to the account ${ask.account ?? "they chose"}, which you now run on, and which would read this whole context${ask.tokens === undefined ? "" : ` of ${tokensText(ask.tokens)} tokens`} at every step, so hand off now: a continued session on that account carries the work on from where it stopped. Say exactly where it stopped and what the next step was.`;
	}
}

/** The message that starts the handoff's turn. */
export function handoffPrompt(ask: HandoffAsk): string {
	return [
		why(ask),
		"The continued session starts from the system prompt, with the task state, then your handoff and the user's last message and your last answer, word for word; nothing else of this session reaches it.",
		ask.hasTask
			? "First bring the task state up to date with the task tool: tick the finished steps, and add the decisions with why and the open questions it does not hold yet. Give this session's line with it."
			: "First give this session's line with the task tool.",
		"If this session learned something the hard way that no lesson or document holds yet, propose it with the lesson tool too; propose nothing otherwise.",
		`Then answer with the handoff alone, in Markdown under these four headings, in at most about ${HANDOFF_WORDS.toLocaleString("en-US")} words:`,
		HANDOFF_HEADINGS.map((heading) => `## ${heading}`).join("\n"),
		"Write what the task state does not hold and the continued session could not find again: exact error messages, dead ends and why they failed, commands that matter, edits left half done. Castro adds the files changed, the commits and the commands run itself.",
		...(ask.focus ? [`The user asks the continued session to focus on: ${ask.focus}`] : []),
	].join("\n\n");
}

/** Text cut to about so many tokens, keeping its start and end, saying where the rest is. */
export function cutMiddle(text: string, maxTokens: number, rest: string): { text: string; cut: boolean } {
	if (estimateTokens(text) <= maxTokens) return { text, cut: false };
	const keep = maxTokens * 2;
	const head = text.slice(0, keep);
	const tail = text.slice(-keep);
	const gone = text.length - head.length - tail.length;
	return { text: `${head}\n\n[… ${gone} characters cut here; ${rest} …]\n\n${tail}`, cut: true };
}

/** The handoff in the agent's answer: from its first heading on, as some models say a word before it, cut to its cap. */
export function handoffFromAnswer(answer: string, sessionId: string): string {
	const trimmed = answer.trim();
	const first = trimmed.search(/^## /m);
	const handoff = first > 0 ? trimmed.slice(first) : trimmed;
	return cutMiddle(handoff, HANDOFF_TOKEN_CAP, `the whole of it is in session ${shortSessionId(sessionId)}`).text;
}

export interface HandoffSource {
	/** The session that handed off. */
	id: string;
	file?: string;
	reason: HandoffReason;
	tokens?: number;
	task?: string;
	focus?: string;
	/** The account the continued session goes on with, for a switch. */
	account?: string;
	/** What the account it moved from hit, for a handoff after a limit. */
	limit?: string;
}

function from(source: HandoffSource): string {
	const id = shortSessionId(source.id);
	switch (source.reason) {
		case "threshold":
			return `session ${id}, which handed off${source.tokens === undefined ? "" : ` at ${tokensText(source.tokens)} tokens`}, past its handoff threshold`;
		case "asked":
			return `session ${id}, which handed off as the user asked`;
		case "idle":
			return `session ${id}, which handed off while the user was away, before its prompt cache expired`;
		case "switch":
			return `session ${id}, which handed off as the user moved it to the account ${source.account ?? "they chose"}`;
		case "limit":
			return `session ${id}, which stopped in the middle of its work as ${source.limit ?? "its account hit a limit"}, and handed off as the user moved it to the account ${source.account ?? "they chose"}`;
	}
}

/**
 * The message that starts the run that carries the work on after an account's limit stopped it, on the account the
 * session moved to, or in the continued session it handed off to.
 */
export function carryOnPrompt(limit: string, account: string, continued: boolean): string {
	return continued
		? `The session before stopped in the middle of its work as ${limit}. Carry the work on from where it stopped, on the account ${account}.`
		: `The last request failed as ${limit}, so this session moved to the account ${account}. Carry the work on from where it stopped.`;
}

/** What the facts Castro collected add to a handoff, or a compaction's summary. */
function factsSection(facts: string): string[] {
	return facts ? ["## What Castro collected", facts] : [];
}

/** The message a continued session starts with, as the model reads it. */
export function continuedMessage(
	source: HandoffSource,
	handoff: string,
	facts: string,
	exchange: { user: boolean; answer: boolean },
): string {
	const follows =
		exchange.user && exchange.answer
			? "The user's last message and your last answer follow, as they were."
			: exchange.user
				? "The user's last message follows, as it was."
				: exchange.answer
					? "Your last answer follows, as it was."
					: "";
	return [
		`This session carries on from ${from(source)}. Its handoff:`,
		handoff,
		...factsSection(facts),
		`The history tool reads session ${shortSessionId(source.id)} for what this leaves out.`,
		...(source.focus ? [`The user asked this session to focus on: ${source.focus}`] : []),
		...(follows ? [follows] : []),
	].join("\n\n");
}

/** The handoff's file: who wrote it and why, then the handoff and the facts. */
export function renderHandoffFile(source: HandoffSource, handoff: string, facts: string, written: number): string {
	const header = {
		session: source.id,
		...(source.file ? { file: source.file } : {}),
		...(source.task ? { task: source.task } : {}),
		reason: source.reason,
		...(source.account ? { account: source.account } : {}),
		...(source.limit ? { limit: source.limit } : {}),
		...(source.tokens === undefined ? {} : { tokens: String(source.tokens) }),
		written: new Date(written).toISOString(),
	};
	return writeFrontMatter(header, `${[handoff, ...factsSection(facts)].join("\n\n")}\n`);
}

/** Compaction's summary, as the safety net for a run that overflows: the task state now, and what Castro collected. */
export function compactionSummary(task: Task, facts: string): string {
	return [
		`The earlier part of this session was compacted to fit the model's context window. Its task ${task.name} holds what it was doing; its task state now:`,
		renderStateForAgent(task.state) || "(empty)",
		...factsSection(facts),
	].join("\n\n");
}
