// The /model picker (docs/phase-3-plan.md step 2), in place of pi's model selector and in its look: a row for each model
// under each account the folder's list names, with the account's provider and kind, and a subscription's limit window
// closest to running out, or that it reached a limit. It searches as pi's does, Tab switches to the session's scoped
// models where there are any, Enter chooses and pi's save key makes the model the default too. It refreshes the model
// catalogs as it opens, as pi's does, and the limit windows show as agents learn them. The limit prompt (step 3) opens
// it headed by the limit the session's account hit, on the first row that can carry the turn on.
import { DynamicBorder, type ExtensionUIContext, keyHint } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	type Focusable,
	getSelectPageIndex,
	Input,
	type KeybindingsManager,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { joinedLines } from "../../tui/frame.ts";
import { resetText } from "../../tui/meters.ts";
import {
	isLimited,
	type LimitWindow,
	type ProviderLimits,
	tightestWindow,
	windowAt,
} from "../../usage/limit-windows.ts";
import type { Model } from "../routed-model.ts";
import { type ModelRow, searchRows } from "./model-rows.ts";

type Theme = ExtensionUIContext["theme"];

const MAX_VISIBLE = 10;
const MODEL_COLUMN = 48;
const ACCOUNT_COLUMN = 28;

export type PickedModel = { row: ModelRow<Model>; asDefault: boolean };

export interface ModelPickerOptions {
	theme: Theme;
	keybindings: KeybindingsManager;
	requestRender: () => void;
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
	/** What the list holds, as the line above the search says it. */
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

export class ModelPicker implements Component, Focusable {
	readonly #options: ModelPickerOptions;
	readonly #search = new Input();
	readonly #border = new DynamicBorder();
	readonly #abort = new AbortController();
	readonly #stopWatching: () => void;
	readonly #now: () => number;
	#all: ModelRow<Model>[] = [];
	#shown: ModelRow<Model>[] = [];
	#selected = 0;
	#scope: "all" | "scoped";
	#status: { text: string; kind: "muted" | "success" | "error" } | undefined = {
		text: "Refreshing model catalogs…",
		kind: "muted",
	};
	#closed = false;
	#focused = false;

	constructor(options: ModelPickerOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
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
	}

	invalidate(): void {
		this.#border.invalidate();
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
		this.#status = problem ? { text: problem, kind: "error" } : { text: "Model catalogs refreshed.", kind: "success" };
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
		const page = getSelectPageIndex(keys, data, this.#selected, count, MAX_VISIBLE);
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

	#windowText(window: LimitWindow, withReset: boolean): string {
		const { theme } = this.#options;
		const used = Math.round(window.used);
		const color = used >= 90 ? "error" : used >= 70 ? "warning" : "muted";
		const reset =
			withReset && window.resetsAt !== undefined ? ` resets ${resetText(window.resetsAt, this.#now())}` : "";
		return `${theme.fg(color, `${window.label} ${used}%`)}${theme.fg("dim", reset)}`;
	}

	/** The account's provider and kind, and for a subscription, its window closest to running out. */
	#accountText(row: ModelRow<Model>): string {
		const { theme } = this.#options;
		const { account } = row;
		const kind = account.kind ? ` ${account.kind}` : "";
		const parts = [theme.fg("muted", `${account.service}${kind}`)];
		const tightest = account.kind === "subscription" ? this.#tightest(row.model.provider) : undefined;
		if (this.#spent(row)) parts.push(theme.fg("error", "limit reached"));
		else if (tightest) parts.push(this.#windowText(tightest, false));
		if (this.#options.isDefault(row)) parts.push(theme.fg("muted", "default"));
		return parts.join(theme.fg("muted", " · "));
	}

	#rowLine(row: ModelRow<Model>, selected: boolean, widths: { model: number; account: number }): string {
		const { theme } = this.#options;
		const cursor = selected ? theme.fg("accent", "→ ") : "  ";
		const current = same(row, this.#options.current) ? theme.fg("accent", "✓ ") : "  ";
		const name = distinctName(row.model);
		const model = truncateToWidth(
			`${selected ? theme.fg("accent", row.model.id) : row.model.id}${name ? theme.fg("muted", ` (${name})`) : ""}`,
			widths.model,
			"…",
		);
		const account = truncateToWidth(theme.fg("text", row.account.name), widths.account, "…");
		const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - visibleWidth(text)));
		return `${cursor}${current}${pad(model, widths.model)}  ${pad(account, widths.account)}  ${this.#accountText(row)}`;
	}

	/** What the selected row is: the model's name, its account, and a subscription's every window. */
	#detail(row: ModelRow<Model>): string[] {
		const { theme } = this.#options;
		const { account, model } = row;
		const what = `${model.name || model.id} · ${account.name}${account.kind ? `, ${account.service} ${account.kind}` : ""}`;
		const lines = [theme.fg("muted", `  ${what}`)];
		if (account.kind !== "subscription") return lines;
		const limits = this.#options.limits(model.provider);
		const now = this.#now();
		const windows = (limits?.windows ?? []).map((window) => windowAt(window, now));
		const plan = limits?.plan ? theme.fg("muted", `${limits.plan}: `) : "";
		lines.push(
			windows.length > 0
				? `  ${plan}${windows.map((window) => this.#windowText(window, true)).join(theme.fg("muted", " · "))}`
				: theme.fg("dim", "  No limit windows known yet"),
		);
		return lines;
	}

	render(width: number): string[] {
		const { theme, hint, title } = this.#options;
		const lines: string[] = [...this.#border.render(width), ""];
		if (title) {
			lines.push(...wrapTextWithAnsi(title, Math.max(10, width - 2)).map((line) => theme.fg("error", line)), "");
		}
		if (this.#options.scoped) {
			const scope = (name: "all" | "scoped") => theme.fg(this.#scope === name ? "accent" : "muted", name);
			lines.push(`${theme.fg("muted", "Scope: ")}${scope("all")}${theme.fg("muted", " | ")}${scope("scoped")}`);
			lines.push(`${keyHint("tui.input.tab", "scope")}${theme.fg("muted", " (all/scoped)")}`);
		}
		lines.push(theme.fg("warning", hint), "");
		lines.push(...this.#search.render(width), "");

		const count = this.#shown.length;
		const start = Math.max(0, Math.min(this.#selected - Math.floor(MAX_VISIBLE / 2), count - MAX_VISIBLE));
		const end = Math.min(start + MAX_VISIBLE, count);
		const modelWidth = Math.min(
			MODEL_COLUMN,
			Math.max(
				8,
				...this.#shown.map((row) => {
					const name = distinctName(row.model);
					return visibleWidth(row.model.id) + (name ? name.length + 3 : 0);
				}),
			),
		);
		const accountWidth = Math.min(
			ACCOUNT_COLUMN,
			Math.max(4, ...this.#shown.map((row) => visibleWidth(row.account.name))),
		);
		for (let index = start; index < end; index++) {
			const row = this.#shown[index];
			if (row) lines.push(this.#rowLine(row, index === this.#selected, { model: modelWidth, account: accountWidth }));
		}
		if (start > 0 || end < count) lines.push(theme.fg("muted", `  (${this.#selected + 1}/${count})`));
		const selected = this.#shown[this.#selected];
		if (count === 0) lines.push(theme.fg("muted", "  No matching models"));
		else if (selected) lines.push("", ...this.#detail(selected));
		const status = this.#status;
		if (status) {
			lines.push(
				"",
				...wrapTextWithAnsi(status.text, Math.max(10, width - 2)).map((line) => theme.fg(status.kind, `  ${line}`)),
			);
		}
		const keys = [
			keyHint("tui.select.confirm", "to select"),
			keyHint("app.models.save", "to set as default"),
			keyHint("tui.select.cancel", this.#options.cancel ?? "to cancel"),
		];
		lines.push(
			"",
			...joinedLines(keys, theme.fg("muted", " · "), width, { lead: "  " }),
			...this.#border.render(width),
		);
		return lines.map((line) => truncateToWidth(line, width, ""));
	}
}
