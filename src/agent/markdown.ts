// How Castro changes the Markdown the page shows, for display only: the session and the model's context keep the plain
// text. File references become castro: links.
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities } from "@earendil-works/pi-tui";
import { type LinkWriter, linkerFor, linkMarkdown, PathResolver } from "./links.ts";

/**
 * Writes a castro: link into Markdown as an OSC 8 hyperlink, in the color of links when there is a theme. It ends with
 * BEL rather than Esc \, whose backslash Markdown would take for an escape before punctuation.
 */
export function hyperlinkWriter(theme: ExtensionUIContext["theme"] | undefined): LinkWriter {
	return (text, url) => {
		const shown = theme ? theme.fg("mdLink", text) : text;
		return `\x1b]8;;${url}\x07${shown}\x1b]8;;\x07`;
	};
}

/**
 * Links the file references in messages, which are relative to the session's folder. Without hyperlinks in the terminal,
 * pi would print each link's address beside it, so references stay plain text.
 */
export function linkedMarkdown(pi: ExtensionAPI): void {
	let ui: ExtensionUIContext | undefined;
	let cwd = process.cwd();
	pi.on("session_start", (_event, ctx) => {
		cwd = ctx.cwd;
		ui = ctx.mode === "tui" ? ctx.ui : undefined;
	});
	const link = linkerFor(new PathResolver(), () => [cwd]);
	pi.registerMarkdownTransformer(
		(markdown) => (getCapabilities().hyperlinks ? linkMarkdown(markdown, link, hyperlinkWriter(ui?.theme)) : markdown),
		{ messageTypes: ["user", "assistant", "assistant-thinking"] },
	);
}
