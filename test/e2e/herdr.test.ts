import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, inject } from "vitest";
import type { TestHerdr } from "../support/herdr.ts";
import { test } from "./fixtures.ts";

const castroPackage = inject("castroPackage");
const linkProbePlugin = fileURLToPath(new URL("./link-probe-plugin", import.meta.url));

const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

async function newPane(herdr: TestHerdr): Promise<string> {
	const created = await herdr.cli<{ root_pane: { pane_id: string } }>(
		"workspace",
		"create",
		"--cwd",
		herdr.home,
		"--focus",
	);
	return created.root_pane.pane_id;
}

const readIfThere = (path: string) => {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return "";
	}
};

async function waitForText(path: string, expected: string, timeoutMs = 30_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!readIfThere(path).includes(expected)) {
		if (Date.now() > deadline) throw new Error(`${path} never held ${expected}; it holds:\n${readIfThere(path)}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

describe("Castro in herdr", () => {
	test("runs the built castro in a pane", async ({ herdr }) => {
		const pane = await newPane(herdr);
		const { version } = JSON.parse(readFileSync(join(castroPackage, "package.json"), "utf8")) as { version: string };
		const castro = `${shellQuote(process.execPath)} ${shellQuote(join(castroPackage, "bin", "castro.js"))}`;
		await herdr.cli("pane", "run", pane, `${castro} --version`);
		await herdr.cli("pane", "wait-output", pane, "--match", `castro ${version}`, "--timeout", "10000");
	});

	test("passes a Ctrl+clicked castro: link to a plugin's link handler, and a plain click to no one", async ({
		herdr,
	}) => {
		await herdr.cli("plugin", "link", linkProbePlugin);
		const client = herdr.attachClient();
		try {
			const pane = await newPane(herdr);
			const plainUrl = "castro:///tmp/plain.md#L1";
			const ctrlUrl = "castro:///tmp/with%20space/na%C3%AFve.md#L12";
			const link = (url: string, text: string) => `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
			const links = join(herdr.root, "links.txt");
			writeFileSync(links, `${link(plainUrl, "plain-link")} and ${link(ctrlUrl, "ctrl-link")}\n`);
			await herdr.cli("pane", "run", pane, `cat ${shellQuote(links)}`);
			await client.waitForScreen("ctrl-link");

			const plain = client.find("plain-link");
			const ctrl = client.find("ctrl-link");
			if (!plain || !ctrl) throw new Error(`The links are not on the screen:\n${client.screen()}`);
			// The Ctrl+click first; then, past any double-click window, a plain click, which must add nothing.
			const clicked = join(herdr.home, "clicked-links.log");
			client.click(ctrl, { ctrl: true });
			await waitForText(clicked, ctrlUrl).catch(async (error) => {
				const pluginLog = await herdr.cli("plugin", "log", "list").catch((e) => e.message);
				throw new Error(`${error.message}\nscreen:\n${client.screen()}\nplugin log: ${JSON.stringify(pluginLog)}`);
			});
			await new Promise((resolve) => setTimeout(resolve, 600));
			client.click(plain);
			await new Promise((resolve) => setTimeout(resolve, 600));
			expect(readFileSync(clicked, "utf8")).toBe(`${ctrlUrl}\n`);
		} finally {
			client.dispose();
		}
	});
});
