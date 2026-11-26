import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Created by start-session.sh, to check that a percent-encoded path reaches the link handler intact.
const ENCODED_PATH_FIXTURE = "/tmp/castro-exp01/with space/naïve file.md";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Loaded with `castro -e` on top of experiment 4's entry point and faux model.
 * Records Cmd shortcuts, and /links makes the faux model reply with file references as castro: links.
 */
export default function (pi: ExtensionAPI): void {
	const record = (line: string) => {
		const path = process.env.CASTRO_EXP_LOG;
		if (path) appendFileSync(path, `pi ${line}\n`);
	};

	for (const key of ["super+b", "super+alt+b", "super+f8", "super+shift+f", "super+w"]) {
		pi.registerShortcut(key, {
			description: `Castro experiment 1: ${key}`,
			handler: async (ctx) => {
				record(`shortcut ${key} fired`);
				ctx.ui.notify(`pi received ${key}`, "info");
			},
		});
	}

	pi.registerCommand("links", {
		description: "Reply with castro: file references to Ctrl+click (Castro experiment 2, Phase 1 milestone 1)",
		handler: async (_args, ctx) => {
			// castro:///abs/path#L12 is a file: URL under Castro's own scheme, which no app claims.
			const link = (file: string, line?: number) => {
				const fileUrl = pathToFileURL(resolve(ctx.cwd, file)).href;
				const url = `castro:${fileUrl.slice("file:".length)}${line ? `#L${line}` : ""}`;
				return `[${file}${line ? `:${line}` : ""}](${url})`;
			};
			pi.sendUserMessage(
				`File references: ${link("docs/SPEC.md", 230)}, ${link(ENCODED_PATH_FIXTURE, 2)} and ${link("README.md")}.`,
			);
		},
	});
}
