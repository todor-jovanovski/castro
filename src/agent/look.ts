// Castro's own look in the agent (docs/phase-1-plan.md, milestone 9): a header with Castro's wordmark and keys, a footer
// with where you are, the model, and meters for the limit windows and the context that glide as they change, and a
// working indicator in Castro's colors, all in Rosé Pine, as the editor beside it.
import { readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { piVersion } from "../build-info.ts";
import { thisBuild } from "../cli/version.ts";
import { PI_ACTIONS } from "../keymap/pi-actions.ts";
import { keysPaths } from "../keymap/places.ts";
import { homePath } from "../tui/home-path.ts";
import { bar, tokens } from "../tui/meters.ts";
import { Frames, fadeAt, Glide } from "../tui/motion.ts";
import { Paint, palette } from "../tui/palette.ts";
import { LimitMeters } from "../tui/usage-meters.ts";
import { SHIMMER_MS, WORDMARK_WIDTH, wordmark } from "../tui/wordmark.ts";
import { type LimitWindow, mainWindows, readProviderLimits } from "../usage/limit-windows.ts";
import { SUBSCRIPTION_KEY_SERVICES } from "../usage/usage-endpoints.ts";
import { accountNameOf, serviceOf } from "./accounts/known-accounts.ts";
import { rememberTui } from "./agent-tui.ts";
import { backgroundCommands } from "./background-tools.ts";
import { Elsewhere } from "./elsewhere.ts";
import { handoffLimit } from "./handoff.ts";
import { lessonQueue } from "./lesson-session.ts";
import { currentOpenSession, onOpenSessionChange } from "./open-session.ts";
import { type Model, limitsModel as modelWithLimits, routedModel } from "./routed-model.ts";
import { onLimitWindowsChange } from "./usage-tracking.ts";

type Theme = ExtensionUIContext["theme"];

const WAITING_FADE_MS = 700;

function paintFor(theme: Theme): Paint {
	return new Paint(palette(theme.appearance), theme.getColorMode());
}

/** The keys pi's actions have, as you set them in the keymap or as pi gives them. */
function piKeys(): (id: string) => string {
	let yours: Record<string, string[]> = {};
	try {
		yours = JSON.parse(readFileSync(keysPaths().piKeybindings, "utf8"));
	} catch {}
	return (id) => {
		const keys = yours[id] ?? PI_ACTIONS.find((action) => action.id === id)?.keys ?? [];
		return keys
			.slice(0, 1)
			.map((key) => key.replace("escape", "esc"))
			.join("/");
	};
}

/**
 * Whether a model's requests count against a subscription, whose limit windows the footer shows, as pi's footer tells:
 * a subscription login, or Kimi Coding's, which is a subscription behind an API key.
 */
function onSubscription(ctx: ExtensionContext, model: Model): boolean {
	if (SUBSCRIPTION_KEY_SERVICES.has(serviceOf(model.provider))) return true;
	return (
		ctx.modelRegistry.isUsingOAuth(model) &&
		ctx.modelRegistry.getProvider(model.provider)?.auth.oauth?.isSubscription === true
	);
}

/** Joins parts left and right on one line of a width, cutting the right side first. */
function spread(left: string, right: string, width: number): string {
	const leftWidth = visibleWidth(left);
	const rightWidth = visibleWidth(right);
	if (leftWidth + 2 + rightWidth <= width) return left + " ".repeat(width - leftWidth - rightWidth) + right;
	if (leftWidth >= width) return truncateToWidth(left, width, "…");
	const room = width - leftWidth - 2;
	return room > 4 ? `${left}  ${truncateToWidth(right, room, "…")}` : left;
}

/** The startup header: the wordmark, crossed once by a band of light, beside Castro's version and keys. */
class Header implements Component {
	readonly #ui: ExtensionUIContext;
	readonly #frames: Frames;
	readonly #started = Date.now();
	readonly #key = piKeys();
	#expanded = false;
	#cache: { width: number; lines: string[]; settled: boolean } | undefined;

	constructor(ui: ExtensionUIContext, requestRender: () => void) {
		this.#ui = ui;
		this.#frames = new Frames(() => {
			this.#cache = undefined;
			requestRender();
		});
		this.#frames.until(this.#started + SHIMMER_MS);
	}

	setExpanded(expanded: boolean): void {
		this.#expanded = expanded;
		this.#cache = undefined;
	}

	invalidate(): void {
		this.#cache = undefined;
	}

	dispose(): void {
		this.#frames.dispose();
	}

	render(width: number): string[] {
		if (this.#cache?.width === width && this.#cache.settled) return this.#cache.lines;
		const now = Date.now();
		const progress = fadeAt(this.#started, SHIMMER_MS, now);
		const paint = paintFor(this.#ui.theme);
		const { subtle, muted, text, iris } = paint.colors;
		const key = this.#key;
		const hint = (keys: string, what: string) => `${paint.fg(text, keys)} ${paint.fg(muted, what)}`;
		const dot = paint.fg(muted, " · ");
		const hints = [
			hint(key("app.interrupt"), "interrupt"),
			hint(`${key("app.clear")}/${key("app.exit")}`, "clear/exit"),
			hint("/", "commands"),
			hint("!", "bash"),
			hint(key("app.tools.expand"), this.#expanded ? "less" : "more"),
		];
		const more = [
			hint(key("app.model.select"), "model"),
			hint(key("app.thinking.cycle"), "thinking"),
			hint(key("app.message.followUp"), "queue a follow-up"),
			hint(key("app.editor.external"), "external editor"),
			hint(key("app.suspend"), "suspend"),
			hint("/sessions", "every open session"),
			hint("/usage", "every subscription's limits"),
			hint("↓ or /background", "commands in the background"),
		];
		const version = `${paint.style("castro", { fg: iris, bold: true })} ${paint.fg(subtle, thisBuild())}${paint.fg(muted, ` · pi ${piVersion}`)}`;
		const art = wordmark(paint, progress < 1 ? progress : undefined);
		const gap = "   ";
		const indent = " ";
		const textWidth = width - indent.length - WORDMARK_WIDTH - gap.length;
		let lines: string[];
		if (textWidth >= 24) {
			const side = [version, hints.join(dot)];
			lines = art.map((line, row) => truncateToWidth(`${indent}${line}${gap}${side[row] ?? ""}`, width, ""));
		} else {
			lines = [`${indent}${version}`, truncateToWidth(`${indent}${hints.join(dot)}`, width, "")];
		}
		if (this.#expanded) {
			for (const line of more)
				lines.push(truncateToWidth(`${indent}${" ".repeat(WORDMARK_WIDTH)}${gap}${line}`, width, ""));
		}
		this.#cache = { width, lines, settled: progress >= 1 };
		return lines;
	}
}

interface UsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	/** How much of the latest response's prompt the provider's cache served, in percent, once caching is in play. */
	cacheHitRate?: number;
}

/** The tokens and cost of every request the session made, counted again only when the session grows. */
class SessionTotals {
	#key = "";
	#totals: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

	of(ctx: ExtensionContext): UsageTotals {
		const manager = ctx.sessionManager;
		const entries = manager.getEntries();
		const key = `${manager.getSessionId()}:${entries.length}:${manager.getLeafId()}`;
		if (key === this.#key) return this.#totals;
		const totals: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
		const add = (
			usage:
				| { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } }
				| undefined,
		) => {
			if (!usage) return;
			totals.input += usage.input ?? 0;
			totals.output += usage.output ?? 0;
			totals.cacheRead += usage.cacheRead ?? 0;
			totals.cacheWrite += usage.cacheWrite ?? 0;
			totals.cost += usage.cost?.total ?? 0;
		};
		for (const entry of entries) {
			if (entry.type === "message" && entry.message.role === "assistant") {
				const usage = entry.message.usage;
				add(usage);
				const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
				totals.cacheHitRate = prompt > 0 ? (usage.cacheRead / prompt) * 100 : undefined;
			} else if (entry.type === "message" && entry.message.role === "toolResult") add(entry.message.usage);
			else if (entry.type === "usage") add(entry.usage);
			else if ((entry.type === "compaction" || entry.type === "branch_summary") && "usage" in entry) add(entry.usage);
		}
		if (totals.cacheRead === 0 && totals.cacheWrite === 0) totals.cacheHitRate = undefined;
		this.#key = key;
		this.#totals = totals;
		return totals;
	}
}

interface FooterData {
	getGitBranch(): string | null;
	getExtensionStatuses(): ReadonlyMap<string, string>;
	getAvailableProviderCount(): number;
}

/** Whether pi's auto-compaction is on, which pi's footer marks with (auto) beside the context. */
function autoCompaction(pi: ExtensionAPI): boolean {
	return pi.getSettings().compaction?.enabled !== false;
}

/** Whether pi's experimental features are on, which pi's footer flags with xp. */
function experimental(): boolean {
	return process.env.PI_EXPERIMENTAL === "1";
}

/** Castro's footer: where you are and the model, then the meters, then what extensions put in the status line. */
class Footer implements Component {
	readonly #ui: ExtensionUIContext;
	readonly #context: () => ExtensionContext | undefined;
	readonly #pi: ExtensionAPI;
	readonly #data: FooterData;
	readonly #frames: Frames;
	readonly #meters: LimitMeters;
	readonly #contextGlide = new Glide(0, 600);
	readonly #totals = new SessionTotals();
	readonly #stopWatching: () => void;
	readonly #elsewhere: Elsewhere;
	readonly #stopOwnChanges: () => void;
	readonly #stopBackground: () => void;
	readonly #stopLessons: () => void;
	#waitingShown = { count: 0, at: 0 };
	#backgroundShown = { count: 0, at: 0 };
	#lessonsShown = { count: 0, at: 0 };
	#limits: { provider: string; windows: LimitWindow[] } | undefined;

	constructor(
		ui: ExtensionUIContext,
		context: () => ExtensionContext | undefined,
		pi: ExtensionAPI,
		data: FooterData,
		requestRender: () => void,
	) {
		this.#ui = ui;
		this.#context = context;
		this.#pi = pi;
		this.#data = data;
		this.#frames = new Frames(requestRender);
		this.#meters = new LimitMeters(this.#frames);
		this.#stopWatching = onLimitWindowsChange(() => {
			this.#limits = undefined;
			requestRender();
		});
		this.#elsewhere = new Elsewhere(requestRender);
		this.#stopOwnChanges = onOpenSessionChange(() => requestRender());
		this.#stopBackground = backgroundCommands().onChange(() => requestRender());
		this.#stopLessons = lessonQueue.onChange(() => requestRender());
	}

	invalidate(): void {
		this.#limits = undefined;
	}

	dispose(): void {
		this.#frames.dispose();
		this.#stopWatching();
		this.#elsewhere.dispose();
		this.#stopOwnChanges();
		this.#stopBackground();
		this.#stopLessons();
	}

	#windows(provider: string | undefined): LimitWindow[] {
		if (!provider) return [];
		if (this.#limits?.provider !== provider) {
			this.#limits = { provider, windows: readProviderLimits(provider)?.windows ?? [] };
		}
		return mainWindows(this.#limits.windows);
	}

	render(width: number): string[] {
		const ctx = this.#context();
		if (!ctx) return [];
		const now = Date.now();
		const paint = paintFor(this.#ui.theme);
		const { iris, subtle, muted, text, pine, foam, gold, rose } = paint.colors;
		const dot = paint.fg(muted, " · ");

		const branch = this.#data.getGitBranch();
		// The session's task with the plan's progress, or else the name you gave the session, or else its first prompt, as
		// the orchestrator shows it.
		const record = currentOpenSession();
		const title = record?.task?.label ?? ctx.sessionManager.getSessionName() ?? record?.session.title;
		const where = [
			`${paint.fg(iris, "◆")} ${paint.fg(subtle, homePath(ctx.sessionManager.getCwd()))}`,
			branch ? ` ${paint.fg(pine, branch)}` : "",
			title ? `${dot}${paint.fg(text, title)}` : "",
		].join("");
		const model = ctx.model;
		// Under a virtual model, the model that answered last, whose limits apply.
		const routed = routedModel(ctx);
		const limitsModel = modelWithLimits(ctx);
		const thinking = model?.reasoning ? this.#pi.getThinkingLevel() : undefined;
		const waiting = this.#elsewhere.waiting;
		if (waiting > this.#waitingShown.count) {
			this.#waitingShown = { count: waiting, at: now };
			this.#frames.until(now + WAITING_FADE_MS);
		} else if (waiting < this.#waitingShown.count) this.#waitingShown = { count: waiting, at: 0 };
		// Another session that starts waiting fades in, so it catches your eye without flashing.
		const waitingColor = paint.mix(muted, gold, fadeAt(this.#waitingShown.at, WAITING_FADE_MS, now));
		// Commands running in the background, which Down in the empty message editor shows; a new one fades in too.
		const background = backgroundCommands().running();
		if (background > this.#backgroundShown.count) {
			this.#backgroundShown = { count: background, at: now };
			this.#frames.until(now + WAITING_FADE_MS);
		} else if (background < this.#backgroundShown.count) this.#backgroundShown = { count: background, at: 0 };
		const backgroundColor = paint.mix(muted, foam, fadeAt(this.#backgroundShown.at, WAITING_FADE_MS, now));
		// The project's lesson proposals waiting for review, whichever session proposed them; a new one fades in too.
		const lessons = lessonQueue.waiting;
		if (lessons > this.#lessonsShown.count) {
			this.#lessonsShown = { count: lessons, at: now };
			this.#frames.until(now + WAITING_FADE_MS);
		} else if (lessons < this.#lessonsShown.count) this.#lessonsShown = { count: lessons, at: 0 };
		const lessonsColor = paint.mix(muted, rose, fadeAt(this.#lessonsShown.at, WAITING_FADE_MS, now));
		// The session's account, by its name, or where the model's provider is no account, the provider.
		const account = model ? accountNameOf(model.provider) : undefined;
		const modelText = (withProvider: boolean) =>
			[
				waiting ? `${paint.fg(waitingColor, `◆ ${waiting} waiting`)}${paint.fg(muted, " /sessions")}${dot}` : "",
				background ? `${paint.fg(backgroundColor, `▸ ${background} in background`)}${paint.fg(muted, " ↓")}${dot}` : "",
				lessons ? `${paint.fg(lessonsColor, `✎ ${lessons} to review`)}${paint.fg(muted, " /lessons")}${dot}` : "",
				model && withProvider ? paint.fg(muted, `${account ?? model.provider} `) : "",
				model ? paint.fg(foam, model.id) : paint.fg(muted, "no model"),
				routed ? paint.fg(subtle, ` → ${routed.id}`) : "",
				thinking ? `${dot}${paint.fg(subtle, thinking === "off" ? "thinking off" : thinking)}` : "",
				experimental() ? `${dot}${paint.style("xp", { fg: gold, bold: true })}` : "",
			].join("");
		// The session's account, or the model's provider where several have models, as pi's footer shows it, unless it
		// would crowd out the rest.
		const withProvider =
			account !== undefined || this.#data.getAvailableProviderCount() > 1 ? modelText(true) : undefined;
		const right =
			withProvider && visibleWidth(where) + 2 + visibleWidth(withProvider) <= width ? withProvider : modelText(false);
		const lines = [spread(where, right, width)];

		const usage = ctx.getContextUsage();
		// While handoffs are automatic the meter measures against the threshold, so you see a handoff coming.
		const limit = usage ? (handoffLimit(usage.contextWindow) ?? usage.contextWindow) : undefined;
		const share = usage?.tokens === null || usage?.tokens === undefined || !limit ? undefined : usage.tokens / limit;
		if (share !== undefined) this.#frames.until(this.#contextGlide.set(share, now));
		const totals = this.#totals.of(ctx);
		const subscription = limitsModel ? onSubscription(ctx, limitsModel) : false;
		const spend = [
			totals.input ? `↑${tokens(totals.input)}` : "",
			totals.output ? `↓${tokens(totals.output)}` : "",
			totals.cacheRead ? `R${tokens(totals.cacheRead)}` : "",
			totals.cacheWrite ? `W${tokens(totals.cacheWrite)}` : "",
			totals.cacheHitRate === undefined ? "" : `CH${totals.cacheHitRate.toFixed(1)}%`,
			totals.cost || subscription ? `$${totals.cost.toFixed(2)}${subscription ? " sub" : ""}` : "",
		]
			.filter(Boolean)
			.join(" ");
		// pi's (auto) for its compaction, which handoffs leave only as a safety net while they are automatic.
		const auto = limit !== usage?.contextWindow || !autoCompaction(this.#pi) ? "" : " (auto)";
		// Limit windows belong to subscriptions; an API key's session has none, whatever other agents learned.
		const windows = subscription ? this.#windows(limitsModel?.provider) : [];
		const meterLine = (barWidth: number, resets: boolean, withSpend: boolean) => {
			const parts = barWidth > 0 ? this.#meters.render(paint, windows, now, { barWidth, resets }) : [];
			if (barWidth === 0) {
				for (const window of windows)
					parts.push(
						`${paint.fg(subtle, window.label)} ${paint.fg(paint.fill(window.used / 100), `${Math.round(window.used)}%`)}`,
					);
			}
			if (usage) {
				const shown = this.#contextGlide.value(now);
				const size = `${usage.tokens === null ? "?" : tokens(usage.tokens)}/${tokens(limit ?? usage.contextWindow)}`;
				parts.push(
					[
						paint.fg(subtle, "ctx"),
						barWidth > 0 ? bar(paint, shown, Math.max(4, barWidth - 2)) : "",
						paint.fg(
							share === undefined ? muted : paint.fill(shown),
							share === undefined ? "?" : `${Math.round(shown * 100)}%`,
						),
						paint.fg(muted, `${size}${auto}`),
					]
						.filter(Boolean)
						.join(" "),
				);
			}
			if (withSpend && spend) parts.push(paint.fg(muted, spend));
			return parts.join("   ");
		};
		// The widest layout that fits: shorter bars, then no reset times or spend, then no bars at all.
		const layouts: [number, boolean, boolean][] = [
			[12, true, true],
			[10, true, false],
			[8, true, false],
			[8, false, false],
		];
		let meters: string | undefined;
		for (const [barWidth, resets, withSpend] of layouts) {
			const line = meterLine(barWidth, resets, withSpend);
			if (visibleWidth(line) <= width) {
				meters = line;
				break;
			}
		}
		meters ??= truncateToWidth(meterLine(0, false, false), width, "…");
		if (meters) lines.push(meters);

		const statuses = [...this.#data.getExtensionStatuses().entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([, status]) =>
				status
					.replace(/[\r\n\t]/g, " ")
					.replace(/ +/g, " ")
					.trim(),
			)
			.filter(Boolean);
		if (statuses.length > 0) lines.push(truncateToWidth(statuses.join(" "), width, paint.fg(muted, "…")));
		return lines;
	}
}

/** The working indicator's frames: a spinner whose color moves from iris through rose to foam and back. */
function workingFrames(paint: Paint): string[] {
	const glyphs = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
	const { iris, rose, foam } = paint.colors;
	const steps = 30;
	return Array.from({ length: steps }, (_, step) => {
		const t = step / steps;
		const color =
			t < 1 / 3
				? paint.mix(iris, rose, t * 3)
				: t < 2 / 3
					? paint.mix(rose, foam, t * 3 - 1)
					: paint.mix(foam, iris, t * 3 - 2);
		return paint.style(glyphs[step % glyphs.length] ?? "⠋", { fg: color, bold: true });
	});
}

/** Gives the agent Castro's header, footer and working indicator in pi's interactive mode. */
export function castroLook(pi: ExtensionAPI): void {
	let latest: ExtensionContext | undefined;
	pi.on("session_start", (_event, ctx) => {
		latest = ctx;
		if (ctx.mode !== "tui") return;
		const ui = ctx.ui;
		if (pi.getSettings().quietStartup !== true) ui.setHeader((tui) => new Header(ui, () => tui.requestRender()));
		ui.setFooter((tui, _theme, data) => {
			rememberTui(tui);
			return new Footer(
				ui,
				() => latest,
				pi,
				data,
				() => tui.requestRender(),
			);
		});
		ui.setWorkingIndicator({ frames: workingFrames(paintFor(ui.theme)), intervalMs: 80 });
	});
	const keep = (_event: unknown, ctx: ExtensionContext) => {
		latest = ctx;
	};
	pi.on("agent_start", keep);
	pi.on("agent_settled", keep);
	pi.on("model_select", keep);
	pi.on("thinking_level_select", keep);
	pi.on("turn_end", keep);
}
