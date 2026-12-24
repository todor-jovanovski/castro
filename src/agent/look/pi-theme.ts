// pi's theme in the look's colors. While you have pi's own theme, which takes the terminal's colors, what pi and its
// extensions draw themselves, as /settings or highlighted code, is drawn in the tones Castro makes of the same colors.
// A theme you chose by name stays as it is, and the tones are made from it instead.
import { Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import {
	type Color,
	colorToHex,
	colorToRgb,
	type TerminalColorMode,
	type TerminalColors,
} from "@earendil-works/pi-tui";
import { asked, mixed, type Tones, tonesOf } from "../../tui/tones.ts";

/** Where pi keeps the theme all of its modules draw with. */
const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");
/** pi's theme made of the terminal's colors, which it has unless you choose another. */
const SYSTEM_THEME = "system";

let own: Theme | undefined;

/** The theme pi has, before Castro dresses it. */
export function piTheme(): Theme | undefined {
	return own;
}

/** Has everything that draws with pi's theme draw with what `dress` makes of it. */
export function dressPiTheme(dress: (theme: Theme) => Theme): void {
	const holder = globalThis as unknown as Record<symbol, Theme | undefined>;
	own = holder[THEME_KEY];
	Object.defineProperty(globalThis, THEME_KEY, {
		configurable: true,
		get: () => own && dress(own),
		set: (theme: Theme | undefined) => {
			own = theme;
		},
	});
}

export const isSystemTheme = (theme: Theme | undefined): boolean => theme?.name === SYSTEM_THEME;

/** The tones for pi's theme: made of the terminal's colors, or of those of a theme you chose. */
export function tonesFor(theme: Theme | undefined, reported: TerminalColors): Tones {
	if (!theme || isSystemTheme(theme)) return tonesOf(reported, theme?.appearance);
	const { colors, appearance } = theme;
	const rgb = (token: ThemeColor) => colorToRgb(colors[token]);
	const hues: ThemeColor[] = ["error", "success", "warning", "syntaxKeyword", "accent", "mdLink"];
	return tonesOf(
		{
			foreground: rgb("text"),
			background: reported.background ?? colorToRgb(tonesOf({}, appearance).ground),
			palette: [rgb("text"), ...hues.map(rgb)],
		},
		appearance,
	);
}

type ThemeColors = ConstructorParameters<typeof Theme>[0];
type ThemeBackgrounds = ConstructorParameters<typeof Theme>[1];

/** pi's own theme in the look's colors. */
export function lookTheme(tones: Tones, mode: TerminalColorMode): Theme {
	const { text, soft, muted, faint, line, accent, works, asks, done, failed, link, ground } = tones;
	const hex = (color: Color) => {
		const kept = asked(color, mode);
		return kept.kind === "indexed" ? kept.index : colorToHex(kept);
	};
	const colors: ThemeColors = {
		accent: hex(accent),
		border: hex(line),
		borderAccent: hex(accent),
		borderMuted: hex(line),
		success: hex(done),
		error: hex(failed),
		warning: hex(asks),
		muted: hex(muted),
		dim: hex(faint),
		text: hex(text),
		thinkingText: hex(muted),
		scrollbarTrack: hex(line),
		scrollbarThumb: hex(muted),
		searchMatchText: hex(text),
		userMessageText: hex(text),
		customMessageText: hex(soft),
		customMessageLabel: hex(accent),
		toolTitle: hex(soft),
		toolOutput: hex(muted),
		mdHeading: hex(text),
		mdLink: hex(link),
		mdLinkUrl: hex(muted),
		mdCode: hex(link),
		mdCodeBlock: hex(soft),
		mdCodeBlockBorder: hex(line),
		mdQuote: hex(soft),
		mdQuoteBorder: hex(line),
		mdHr: hex(line),
		mdListBullet: hex(muted),
		toolDiffAdded: hex(done),
		toolDiffRemoved: hex(failed),
		toolDiffContext: hex(faint),
		syntaxComment: hex(muted),
		syntaxKeyword: hex(accent),
		syntaxFunction: hex(works),
		syntaxVariable: hex(text),
		syntaxString: hex(done),
		syntaxNumber: hex(asks),
		syntaxType: hex(link),
		syntaxOperator: hex(text),
		syntaxPunctuation: hex(text),
		thinkingOff: hex(line),
		thinkingMinimal: hex(faint),
		thinkingLow: hex(muted),
		thinkingMedium: hex(works),
		thinkingHigh: hex(accent),
		thinkingXhigh: hex(asks),
		thinkingMax: hex(failed),
		bashMode: hex(done),
	};
	const raised = hex(mixed(ground, text, tones.dark ? 0.12 : 0.07));
	const backgrounds: ThemeBackgrounds = {
		selectedBg: raised,
		searchMatchBg: hex(mixed(ground, asks, 0.3)),
		userMessageBg: hex(mixed(ground, accent, 0.2)),
		customMessageBg: raised,
		toolPendingBg: "",
		toolSuccessBg: "",
		toolErrorBg: "",
	};
	return new Theme(colors, backgrounds, mode, { name: SYSTEM_THEME, appearance: tones.dark ? "dark" : "light" });
}
