// The /model picker (docs/phase-3-plan.md step 2), in place of pi's model selector: a row for each model under each
// account the folder's list names, with the account's provider and kind, and a subscription's limit window closest to
// running out, or that it reached a limit. It searches as pi's does, Tab switches to the session's scoped models where
// there are any, Enter chooses and pi's save key makes the model the default too. It refreshes the model catalogs as it
// opens, as pi's does, and the limit windows show as agents learn them. The limit prompt (step 3) opens it headed by
// the limit the session's account hit, on the first row that can carry the turn on.
import {
	type Component,
	type Focusable,
	getSelectPageIndex,
	type Input,
	type KeybindingsManager,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { type KeyHint, Sheet, type SheetLine } from "../../tui/hollow.ts";
import { cut, filled, type Line, mark, run, spread, toText, width as widthOf } from "../../tui/ink.ts";
import { keySign } from "../../tui/key-signs.ts";
import { breath, Motion } from "../../tui/motion.ts";
import { fieldOf, scrolled } from "../../tui/overlay-parts.ts";
import { fuel, mixed, type Paint } from "../../tui/tones.ts";
import { meterLines } from "../../tui/usage-meters.ts";
import {
	isLimited,
	type LimitWindow,
	type ProviderLimits,
	tightestWindow,
	windowAt,
} from "../../usage/limit-windows.ts";
import type { Model } from "../routed-model.ts";
import { type ModelRow, searchRows } from "./model-rows.ts";

/** The most models that show at once, and the least. */
const MOST_ROWS = 14;
const LEAST_ROWS = 4;
/** The most cells a model and an account take. */
const MODEL_COLUMN = 48;
const ACCOUNT_COLUMN = 28;
const GAP = 3;

export type PickedModel = { row: ModelRow<Model>; asDefault: boolean };

export interface ModelPickerOptions {
	paint: () => Paint;
	keybindings: KeybindingsManager;
	requestRender: () => void;
	/** The most rows it takes. */
	height: () => number;
	isStill?: boolean;
	/** The rows as they are now, which a refresh of the catalogs changes. */
	rows: () => ModelRow<Model>[];
	/** Whether a row is among the session's scoped models, or undefined while the session has none. */
	scoped?: (row: ModelRow<Model>) => boolean;
	current?: { provider: string; id: string };
	/** The row selected as it opens, the current one unless another is named. */
	initial?: { provider: string; id: string };
	/** Whether it opens on every model even where the session has scoped models. */
	showAll?: boolean;
	/** What brought it up, as a line above everything else, such as the limit the session's account hit. */
	title?: string;
	/** What Esc does, as its key hint says it. */
	cancel?: string;
	/** Whether a row's model has reached a limit beyond what its account's limit windows say. */
	spent?: (row: ModelRow<Model>) => boolean;
	/** Whether a row is the model and account a new session starts on. */
	isDefault: (row: ModelRow<Model>) => boolean;
	limits: (provider: string) => ProviderLimits | undefined;
	/** Calls back when limit windows change; returns how to stop. */
	watchLimits: (changed: () => void) => () => void;
	/** Refreshes the model catalogs, resolving with what went wrong, if anything. */
	refresh: (signal: AbortSignal) => Promise<string | undefined>;
	/** What the list holds, as the line below it says. */
	hint: string;
	search?: string;
	done: (picked: PickedModel | undefined) => void;
	now?: () => number;
}

function same(row: ModelRow<Model>, model: { provider: string; id: string } | undefined): boolean {
	return model !== undefined && row.model.provider === model.provider && row.model.id === model.id;
}

/** A model's name where it says more than its id, as pi's selector shows it. */
function distinctName(model: Model): string | undefined {
	const name = model.name?.trim();
	if (!name) return undefined;
	const words = (text: string) =>
		text
			.toLowerCase()
			.split(/[^\p{L}\p{N}]+/u)
			.filter(Boolean);
	const idWords = new Set(words(model.id));
	const compact = [...idWords].join("");
	return words(name).every((word) => idWords.has(word) || (word.length > 1 && compact.includes(word)))
		? undefined
		: name;
}

/** An account's service and kind, as Anthropic subscription. */
function serviceText({ account }: ModelRow<Model>): string {
	return `${account.service}${account.kind ? ` ${account.kind}` : ""}`;
}

export class ModelPicker implements Component, Focusable {
	/** It draws a frame of its own, so none is drawn around it. */
	readonly hasFrame = true;
	readonly #options: ModelPickerOptions;
	readonly #search: Input;
	readonly #sheet = new Sheet();
	readonly #motion: Motion;
	readonly #abort = new AbortController();
	readonly #stopWatching: () => void;
	readonly #now: () => number;
	#all: ModelRow<Model>[] = [];
	#shown: ModelRow<Model>[] = [];
	#selected = 0;
	#scroll = 0;
	/** How many models showed last, which a page goes by. */
	#room = MOST_ROWS;
	#scope: "all" | "scoped";
	/** Whether the catalogs are being refreshed, and then what went wrong with that. */
	#isRefreshing = true;
	#problem: string | undefined;
	#closed = false;
	#focused = false;

	constructor(options: ModelPickerOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#search = fieldOf(options.paint, "type to search");
		this.#motion = new Motion(options.requestRender);
		this.#motion.still = options.isStill === true;
		this.#scope = options.scoped && !options.showAll ? "scoped" : "all";
		if (options.search) this.#search.setValue(options.search);
		this.#load(options.initial ?? options.current);
		this.#stopWatching = options.watchLimits(() => options.requestRender());
		void this.#refresh();
	}

	get focused(): boolean {
		return this.#focused;
	}

	set focused(value: boolean) {
		this.#focused = value;
		this.#search.focused = value;
	}

	dispose(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.#abort.abort();
		this.#stopWatching();
		this.#motion.dispose();
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key));
	}

	/** Takes the rows as they are now, keeping a model selected where it is still listed. */
	#load(keep: { provider: string; id: string } | undefined): void {
		const scoped = this.#options.scoped;
		const rows = this.#options.rows();
		this.#all = this.#scope === "scoped" && scoped ? rows.filter(scoped) : rows;
		this.#filter(keep);
	}

	#filter(keep: { provider: string; id: string } | undefined): void {
		const query = this.#search.getValue();
		this.#shown = searchRows(this.#all, query);
		const kept = keep ? this.#shown.findIndex((row) => same(row, keep)) : -1;
		this.#selected = kept >= 0 ? kept : query ? 0 : Math.min(this.#selected, Math.max(0, this.#shown.length - 1));
	}

	async #refresh(): Promise<void> {
		const timeout = setTimeout(() => this.#abort.abort(), 15_000);
		let problem: string | undefined;
		try {
			problem = await this.#options.refresh(this.#abort.signal);
		} catch (error) {
			problem = this.#abort.signal.aborted
				? "Model refresh timed out; showing cached models."
				: `Could not refresh model catalogs: ${(error as Error).message}`;
		} finally {
			clearTimeout(timeout);
		}
		if (this.#closed) return;
		this.#isRefreshing = false;
		this.#problem = problem;
		this.#load(this.#shown[this.#selected]?.model);
		this.#options.requestRender();
	}

	#close(picked: PickedModel | undefined): void {
		this.dispose();
		this.#options.done(picked);
	}

	handleInput(data: string): void {
		const keys = this.#options.keybindings;
		const count = this.#shown.length;
		const page = getSelectPageIndex(keys, data, this.#selected, count, this.#room);
		if (keys.matches(data, "tui.input.tab")) {
			if (!this.#options.scoped) return;
			this.#scope = this.#scope === "all" ? "scoped" : "all";
			this.#load(this.#shown[this.#selected]?.model ?? this.#options.current);
		} else if (keys.matches(data, "tui.select.up")) {
			if (count > 0) this.#selected = this.#selected === 0 ? count - 1 : this.#selected - 1;
		} else if (keys.matches(data, "tui.select.down")) {
			if (count > 0) this.#selected = this.#selected === count - 1 ? 0 : this.#selected + 1;
		} else if (page !== undefined) {
			if (count > 0) this.#selected = page;
		} else if (keys.matches(data, "tui.select.confirm")) {
			const row = this.#shown[this.#selected];
			if (row) this.#close({ row, asDefault: false });
			return;
		} else if (keys.matches(data, "tui.select.cancel")) {
			this.#close(undefined);
			return;
		} else if (keys.matches(data, "app.models.save")) {
			const row = this.#shown[this.#selected];
			if (row) this.#close({ row, asDefault: true });
			return;
		} else {
			const before = this.#search.getValue();
			this.#search.handleInput(data);
			if (this.#search.getValue() !== before) this.#filter(undefined);
		}
		this.#options.requestRender();
	}

	/** A subscription's window closest to running out, as it is now. */
	#tightest(provider: string): LimitWindow | undefined {
		const now = this.#now();
		return tightestWindow((this.#options.limits(provider)?.windows ?? []).map((each) => windowAt(each, now)));
	}

	/** Whether a row's account has reached a limit, or its model one of its own, as the limit prompt knows. */
	#spent(row: ModelRow<Model>): boolean {
		return this.#options.spent?.(row) === true || isLimited(this.#options.limits(row.model.provider), this.#now());
	}

	/** What stands at a row's right: that it reached a limit, or how full its tightest window is, and what the row is. */
	#facts({ tones }: Paint, row: ModelRow<Model>): Line {
		const tightest = row.account.kind === "subscription" ? this.#tightest(row.model.provider) : undefined;
		const tags = [
			...(same(row, this.#options.current) ? ["this session's"] : []),
			...(this.#options.isDefault(row) ? ["default"] : []),
		];
		return [
			run(tags.join(", "), tones.accent),
			...(this.#spent(row)
				? [run("  limit reached", tones.failed)]
				: tightest
					? [
							run(`  ${tightest.label} `, tones.muted),
							run(`${Math.round(tightest.used)}%`.padStart(4), fuel(tones, tightest.used / 100)),
						]
					: []),
		];
	}

	#line(paint: Paint, row: ModelRow<Model>, index: number, columns: number[], width: number): SheetLine {
		const { tones, mode } = paint;
		const isHere = index === this.#selected;
		const [model = 0, account = 0, service = 0] = columns;
		const name = distinctName(row.model);
		const what: Line = [run(row.model.id, isHere ? tones.text : tones.soft, { bold: isHere })];
		if (name) what.push(run(`  ${name}`, tones.faint));
		const line: Line = [
			isHere ? mark("❯ ", tones.accent) : mark("  "),
			...filled(cut(what, model), model + GAP),
			...filled(cut([run(row.account.name, tones.soft)], account), account + GAP),
			...(service > 0 ? [run(serviceText(row), tones.faint)] : []),
		];
		const go = () => {
			this.#selected = index;
		};
		return { text: toText(spread(line, this.#facts(paint, row), width), mode), go };
	}

	/** How wide the models, their accounts and the accounts' services are, the last without room where there is none. */
	#columns(paint: Paint, width: number): number[] {
		const widest = (of: (row: ModelRow<Model>) => number) => Math.max(0, ...this.#shown.map(of));
		const model = widest((row) => {
			const name = distinctName(row.model);
			return visibleWidth(row.model.id) + (name ? visibleWidth(name) + 2 : 0);
		});
		const columns = [
			Math.min(model, MODEL_COLUMN, Math.max(8, Math.floor(width * 0.5))),
			Math.min(
				widest((row) => visibleWidth(row.account.name)),
				ACCOUNT_COLUMN,
			),
		];
		const service = widest((row) => visibleWidth(serviceText(row)));
		const facts = widest((row) => widthOf(this.#facts(paint, row)));
		const taken = columns.reduce((sum, each) => sum + each + GAP, 2);
		return taken + service + 2 + facts <= width ? [...columns, service] : columns;
	}

	/** What the selected row is: the model's name, its account, and a subscription's every window. */
	#detail(paint: Paint, row: ModelRow<Model>, width: number): string[] {
		const { tones, mode } = paint;
		const { account, model } = row;
		const what: Line = [
			run(model.name || model.id, tones.soft),
			run(`  ${account.name}${account.kind ? `, ${serviceText(row)}` : ""}`, tones.muted),
		];
		if (account.kind !== "subscription") return [toText(cut(what, width), mode)];
		const limits = this.#options.limits(model.provider);
		if (limits?.plan) what.push(run(`, ${limits.plan}`, tones.muted));
		const first = toText(cut(what, width), mode);
		const now = this.#now();
		if (!limits || limits.windows.length === 0) return [first, paint.fg(tones.faint, "No limit windows known yet")];
		const options = { barWidth: 10, resets: true, scope: model.provider };
		const meters = meterLines(paint, this.#motion, limits.windows, now, options);
		const joined = meters.join("   ");
		return [first, ...(visibleWidth(joined) <= width ? [joined] : meters)];
	}

	/** What stands at the lower edge while the catalogs are refreshed. */
	#refreshing({ tones, mode }: Paint): string {
		if (!this.#isRefreshing) return "";
		this.#motion.breathe(80);
		const light = this.#motion.still ? 1 : breath(this.#motion.now);
		return toText([run("Refreshing the catalogs", mixed(tones.line, tones.works, 0.4 + 0.6 * light))], mode);
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { tones, mode } = paint;
		const { title, hint, scoped, cancel, keybindings } = this.#options;
		const scope = (name: "all" | "scoped") => run(name, this.#scope === name ? tones.accent : tones.faint);
		const [save] = keybindings.getKeys("app.models.save");
		const keys: KeyHint[] = [
			["↵", "use it"],
			...(save ? ([[keySign(save), "by default too"]] as const) : []),
			...(scoped ? ([["⇥", this.#scope === "all" ? "the scoped ones" : "all of them"]] as const) : []),
			["esc", cancel ?? "leave it"],
		];
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "Model",
				right: scoped ? toText([scope("all"), run("  "), scope("scoped")], mode) : "",
				keys,
				said: this.#refreshing(paint),
				most: this.#options.height(),
				...(title ? { edge: tones.asks } : {}),
			},
			(inner, room) => {
				const wrapped = (text: string) => wrapTextWithAnsi(text, inner);
				const above = [
					"",
					...(title ? [...wrapped(paint.bold(tones.text, title)), ""] : []),
					`${paint.fg(tones.accent, "❯")} ${this.#search.render(Math.max(4, inner - 2))[0] ?? ""}`,
					"",
				];
				const selected = this.#shown[this.#selected];
				const below = [
					...(selected ? ["", ...this.#detail(paint, selected, inner)] : []),
					"",
					...(this.#problem ? wrapped(paint.fg(tones.failed, this.#problem)) : []),
					...wrapped(paint.fg(tones.faint, hint)),
					"",
				];
				const least = Math.min(LEAST_ROWS, Math.max(1, this.#shown.length));
				this.#room = Math.max(least, Math.min(MOST_ROWS, room - above.length - below.length));
				const columns = this.#columns(paint, inner);
				const lines = this.#shown.map((row, index) => () => this.#line(paint, row, index, columns, inner));
				const shown = scrolled(lines, this.#selected, this.#room, this.#scroll);
				this.#scroll = shown.scroll;
				const list = shown.rows.map((line) => line());
				if (list.length === 0) list.push(paint.fg(tones.soft, "No model matches."));
				const hidden = this.#shown.length - shown.rows.length;
				if (hidden > 0) below.unshift(paint.fg(tones.faint, `  ${this.#selected + 1} of ${this.#shown.length}`));
				return [...above, ...list, ...below];
			},
		);
	}
}
