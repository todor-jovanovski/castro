// The agent's ui tool, with Castro installed as you would install it: it opens a page in the project's browser, looks at
// it, acts on it by reference, reads its logs, takes a screenshot and evaluates in it, and the browser stops as the
// agent quits; and the debugger attaches to the browser, where a probe on the front end's TypeScript records its hits
// through the source map. The debugger on the browser itself is in test/nvim/debug.test.ts.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { describe, expect } from "vitest";
import { DEBUG_TOOLS } from "../support/search-tools.ts";
import { seedTools } from "../support/seed-editor-plugins.ts";
import { castroPackage, install, test } from "./installed.ts";
import { scriptedModel } from "./scripted-model.ts";

/** Serves a folder's files on a free local port, and answers 500 for /api/, as a broken API would. */
async function served(dir: string): Promise<{ url: string; server: Server }> {
	const server = createServer((request, response) => {
		const path = (request.url ?? "/").split("?")[0] ?? "/";
		if (path.startsWith("/api/")) return response.writeHead(500).end("boom");
		try {
			const body = readFileSync(join(dir, path === "/" ? "index.html" : path));
			const type = path.endsWith(".js") ? "text/javascript" : "text/html";
			response.writeHead(200, { "content-type": type }).end(body);
		} catch {
			response.writeHead(404).end();
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, server };
}

interface Answer {
	error: boolean;
	text: string;
	images: number;
}

function answersOf(stdout: string): Answer[] {
	return stdout
		.split("\n")
		.filter((each) => each.trim())
		.map((each) => JSON.parse(each))
		.filter((event) => event.type === "tool_execution_end")
		.map((event) => {
			const content: { type: string; text?: string }[] = event.result?.content ?? [];
			return {
				error: event.isError as boolean,
				text: content.map((part) => part.text ?? "").join("") + (typeof event.result === "string" ? event.result : ""),
				images: content.filter((part) => part.type === "image").length,
			};
		});
}

/** Stops the Chrome of any project of the sandbox, as an agent the test had to kill left it running. */
function stopBrowsers(home: string): void {
	for (const folder of new Set([home, realpathSync(home)])) {
		spawnSync("/usr/bin/pkill", ["-f", `--user-data-dir=${join(folder, ".castro", "projects")}`]);
	}
}

/** The project's browser's folders under the sandbox's Castro folder. */
function browserFolders(home: string): string[] {
	const projects = join(home, ".castro", "projects");
	return readdirSync(projects)
		.map((project) => join(projects, project, "browser"))
		.filter((dir) => {
			try {
				return readdirSync(dir).length > 0;
			} catch {
				return false;
			}
		});
}

describe("the ui tool", () => {
	test("opens a page in the project's browser, looks, acts, reads the logs, and stops the browser as the agent quits", async ({
		sandbox,
	}) => {
		const env = await install(sandbox);
		const site = join(sandbox.cwd, "site");
		mkdirSync(site);
		writeFileSync(
			join(site, "index.html"),
			`<!doctype html><title>Orders</title>
<h1>Orders</h1>
<label>Customer <input id="customer"></label>
<button onclick="add()">Add order</button>
<ul id="list"></ul>
<script>
function add() {
	const name = document.getElementById("customer").value;
	console.error("adding", name);
	fetch("/api/orders", { method: "POST" }).then((answer) => {
		const item = document.createElement("li");
		item.textContent = name + " " + answer.status;
		document.getElementById("list").append(item);
	});
}
</script>`,
		);
		const { url, server } = await served(site);
		try {
			const model = scriptedModel(sandbox, [
				{ toolCalls: [{ name: "ui", arguments: { action: "look" } }] },
				{ toolCalls: [{ name: "ui", arguments: { action: "open", url } }] },
				{ toolCalls: [{ name: "ui", arguments: { action: "act", do: "type", ref: "e4", text: "Ada" } }] },
				{ toolCalls: [{ name: "ui", arguments: { action: "act", do: "click", ref: "e5" } }] },
				{ toolCalls: [{ name: "ui", arguments: { action: "logs" } }] },
				{ toolCalls: [{ name: "ui", arguments: { action: "act", do: "click", ref: "e99" } }] },
				{ toolCalls: [{ name: "ui", arguments: { action: "screenshot" } }] },
				{ toolCalls: [{ name: "ui", arguments: { action: "evaluate", expression: "document.title" } }] },
				{ text: "Done." },
			]);
			const castro = join(sandbox.home, ".local", "bin", "castro");
			const result = await sandbox.exec(castro, [...model.args, "--mode", "json", "-p", "Add an order for Ada"], {
				env: { ...env, ...model.env },
				timeoutMs: 120_000,
			});
			expect(result.status, result.stderr).toBe(0);
			const answers = answersOf(result.stdout);
			expect(answers[0]).toMatchObject({ error: true, text: expect.stringContaining("The browser is not open") });
			expect(answers[1]?.text).toContain(`Tab 1: "Orders" at ${url}`);
			expect(answers[1]?.text).toContain('- textbox "Customer" [ref=e4]');
			expect(answers[1]?.text).toContain('- button "Add order" [ref=e5]');
			expect(answers[2]).toMatchObject({ error: false, text: expect.stringContaining('Typed "Ada" into e4.') });
			expect(answers[2]?.text).toContain('+     - textbox "Customer" [active] [ref=e4]: Ada');
			const clicked = answers[3]?.text ?? "";
			expect(clicked).toContain("Clicked e5.");
			expect(clicked).toMatch(/\+ {5}- listitem \[ref=e\d+\]: Ada 500/);
			expect(clicked).toContain("New in the logs: 1 console error, 1 failed request; ui logs gives them.");
			expect(answers[4]?.text).toContain(`console.error: adding Ada (${url}:`);
			expect(answers[4]?.text).toContain(`POST ${url}api/orders answered 500 Internal Server Error`);
			expect(answers[5]).toMatchObject({
				error: true,
				text: expect.stringContaining("No element on the page has the reference e99"),
			});
			expect(answers[6]).toMatchObject({
				error: false,
				images: 1,
				text: expect.stringContaining(`Screenshot of ${url}.`),
			});
			expect(answers[7]).toMatchObject({ error: false, text: '"Orders"' });
			// The agent was the last to hold the browser, which stopped as it quit.
			const [folder] = browserFolders(sandbox.home);
			expect(readdirSync(folder as string)).not.toContain("browser.json");
			const running = () =>
				spawnSync("/usr/bin/pgrep", ["-f", `--user-data-dir=${join(folder as string, "profile")}`]).status === 0;
			const deadline = Date.now() + 10_000;
			while (running() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
			expect(running()).toBe(false);
		} finally {
			server.close();
			stopBrowsers(sandbox.home);
		}
	});

	test("attaches the debugger to the browser, which probes the front end's TypeScript through its source map", async ({
		sandbox,
	}) => {
		const env = await install(sandbox);
		await seedTools(sandbox.home, castroPackage, DEBUG_TOOLS);
		const web = join(realpathSync(sandbox.cwd), "web");
		cpSync(join(import.meta.dirname, "..", "fixtures", "debug", "web"), web, { recursive: true });
		buildSync({
			entryPoints: [join(web, "src", "cart.ts")],
			bundle: true,
			sourcemap: true,
			outfile: join(web, "dist", "cart.js"),
			logLevel: "silent",
		});
		const text = "const sum = lines.reduce((all, line) => all + line.price * line.quantity, 0);";
		const line =
			readFileSync(join(web, "src", "cart.ts"), "utf8")
				.split("\n")
				.findIndex((each) => each.includes(text)) + 1;
		const { url, server } = await served(web);
		try {
			const model = scriptedModel(sandbox, [
				{ toolCalls: [{ name: "ui", arguments: { action: "open", url } }] },
				{ toolCalls: [{ name: "debug", arguments: { action: "attach", browser: true } }] },
				{
					toolCalls: [{ name: "debug", arguments: { action: "probe", file: "web/src/cart.ts", line, text, hits: 2 } }],
				},
				{ toolCalls: [{ name: "debug", arguments: { action: "wait", timeout: 30 } }] },
				{ text: "Done." },
			]);
			const castro = join(sandbox.home, ".local", "bin", "castro");
			const result = await sandbox.exec(castro, [...model.args, "--mode", "json", "-p", "Why is the total off?"], {
				env: { ...env, ...model.env },
				timeoutMs: 120_000,
			});
			expect(result.status, result.stderr).toBe(0);
			const answers = answersOf(result.stdout);
			expect(answers[0]?.text).toContain('Tab 1: "Cart"');
			expect(answers[1]).toMatchObject({
				error: false,
				text: expect.stringMatching(/^the browser: process \d+ \(Chrome\) attached\. Its pages' scripts map to web /),
			});
			expect(answers[2]).toMatchObject({
				error: false,
				text: expect.stringContaining(`Probe p1 web/src/cart.ts:${line}`),
			});
			const told = `${answers[2]?.text}${answers[3]?.text}`;
			expect(told).toContain(`Probe p1 hit 1 of 2 at web/src/cart.ts:${line} in Window.total`);
			expect(told).toContain("lines = [{name: 'tea', price: 2.5");
			// The browser's window, which this is in a plain function, says nothing.
			expect(told).not.toContain("this = Window");
		} finally {
			server.close();
			stopBrowsers(sandbox.home);
		}
	});
});
