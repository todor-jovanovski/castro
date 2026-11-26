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

async function waitForFile(path: string, timeoutMs = 10_000): Promise<string> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			return readFileSync(path, "utf8");
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	}
	throw new Error(`${path} never appeared`);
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
			const url = "castro:///tmp/with%20space/na%C3%AFve.md#L12";
			const links = join(herdr.root, "links.txt");
			writeFileSync(
				links,
				`\x1b]8;;${url}\x1b\\plain-link\x1b]8;;\x1b\\ and \x1b]8;;${url}\x1b\\ctrl-link\x1b]8;;\x1b\\\n`,
			);
			await herdr.cli("pane", "run", pane, `cat ${shellQuote(links)}`);
			await client.waitForScreen("ctrl-link");

			const plain = client.find("plain-link");
			const ctrl = client.find("ctrl-link");
			if (!plain || !ctrl) throw new Error(`The links are not on the screen:\n${client.screen()}`);
			client.click(plain);
			client.click(ctrl, { ctrl: true });

			const clicked = await waitForFile(join(herdr.home, "clicked-links.log"));
			expect(clicked).toBe(`${url}\n`);
		} finally {
			client.dispose();
		}
	});
});
