// MAUI apps on phones (docs/phase-4-plan.md's step 5), on real devices, so only where they are given: an Android
// emulator or phone by its serial in CASTRO_TEST_ANDROID, and an iOS simulator by its UDID in CASTRO_TEST_IOS_SIMULATOR.
// Each builds a MAUI app from the .NET SDK's template with test/fixtures/phone over it, runs it as its run
// configuration's command runs it, attaches the debugger as the agent does and probes it, and drives its screen with the
// ui tool's phone part. CI's Macs run no Android emulator, so these run on a developer's Mac.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, inject } from "vitest";
import type { DebugEvent } from "../../src/agent/debug-format.ts";
import { ensureTool } from "../../src/editor/tools/install.ts";
import { readToolLockfile } from "../../src/editor/tools/lockfile.ts";
import { AndroidDevice, androidTools } from "../../src/phone/android.ts";
import { exec } from "../../src/phone/exec.ts";
import { PHONE_FILE, type PhoneRecord } from "../../src/phone/phone-run.ts";
import { Phones } from "../../src/phone/phone-ui.ts";
import { test } from "./debug-agent.ts";

const ANDROID = process.env.CASTRO_TEST_ANDROID;
const IOS_SIMULATOR = process.env.CASTRO_TEST_IOS_SIMULATOR;
// Building a MAUI app takes minutes the first time.
const SLOW = { timeout: 900_000 };
const FIXTURES = join(import.meta.dirname, "..", "fixtures", "phone");
const APP_ID = "com.companyname.phoneapp";

/** The test app, made once per .NET SDK from its MAUI template, with the fixture's page over it. */
function phoneApp(): { project: string; frameworks: string[] } {
	const sdk = spawnSync("dotnet", ["--version"], { encoding: "utf8" }).stdout.trim();
	const dir = join(tmpdir(), `castro-phone-app-${sdk}`);
	const project = join(dir, "PhoneApp.csproj");
	if (!existsSync(project)) {
		rmSync(dir, { recursive: true, force: true });
		const created = spawnSync("dotnet", ["new", "maui", "-n", "PhoneApp", "-o", dir], { encoding: "utf8" });
		if (created.status !== 0) throw new Error(`dotnet new maui failed: ${created.stderr}${created.stdout}`);
	}
	for (const file of readdirSync(FIXTURES)) cpSync(join(FIXTURES, file), join(dir, file));
	const text = readFileSync(project, "utf8");
	const frameworks = [...text.matchAll(/net\d+\.\d+-(android|ios)/g)].map((match) => match[0]);
	return { project, frameworks };
}

interface PhoneRun {
	dir: string;
	runner: ChildProcess;
	output: () => string;
	stop(): void;
}

/** Runs the app as its run configuration's command does, under a stand-in for the run's wrapper. */
function runOnPhone(home: string, platform: "android" | "ios", device: string): PhoneRun {
	const { project, frameworks } = phoneApp();
	const framework = frameworks.find((each) => each.endsWith(`-${platform}`));
	if (!framework) throw new Error(`The MAUI template builds no ${platform} app`);
	const dir = join(home, ".castro", "runs", "place", `dotnet_PhoneApp_${platform}-0000`);
	mkdirSync(dir, { recursive: true });
	const wrapper = spawn("/bin/sleep", ["3600"], { stdio: "ignore" });
	const castro = join(inject("castroPackage"), "bin", "castro.js");
	const runner = spawn(
		inject("nodeProgram"),
		[castro, "__phone-run", platform, "--project", project, "--framework", framework, "--device", device],
		{ cwd: join(project, ".."), env: { ...process.env, CASTRO_RUN_FOLDER: dir }, stdio: ["ignore", "pipe", "pipe"] },
	);
	let output = "";
	runner.stdout?.on("data", (chunk) => {
		output += chunk;
	});
	runner.stderr?.on("data", (chunk) => {
		output += chunk;
	});
	writeFileSync(
		join(dir, "run.json"),
		JSON.stringify({
			name: `dotnet:PhoneApp/${platform}`,
			command: "castro __phone-run",
			cwd: join(project, ".."),
			wrapper: wrapper.pid,
			pid: runner.pid,
			generation: 1,
			state: "running",
			started: Date.now(),
			request: { id: "1", action: "start", by: "agent" },
			log: join(dir, "output.log"),
		}),
	);
	return {
		dir,
		runner,
		output: () => output,
		stop() {
			runner.kill("SIGTERM");
			wrapper.kill();
		},
	};
}

async function phoneRecord(run: PhoneRun, ms = 600_000): Promise<PhoneRecord> {
	const deadline = Date.now() + ms;
	for (;;) {
		if (existsSync(join(run.dir, PHONE_FILE))) return JSON.parse(readFileSync(join(run.dir, PHONE_FILE), "utf8"));
		if (run.runner.exitCode !== null || Date.now() > deadline) {
			throw new Error(`The app did not start: ${run.output().slice(-3000)}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
}

const TICK_TEXT = 'var order = new Order(ticks, $"customer-{ticks}");';
const tickLine = () =>
	readFileSync(join(FIXTURES, "MainPage.xaml.cs"), "utf8")
		.split("\n")
		.findIndex((line) => line.includes(TICK_TEXT)) + 1;

const hitOf = (probe: string) => (event: DebugEvent) => event.kind === "hit" && event.probe === probe;

describe.skipIf(!ANDROID)("a MAUI app on Android", () => {
	test(
		"runs from its run configuration, takes the debugger as it runs, and goes on running when it leaves",
		SLOW,
		async ({ editorServer, agent }) => {
			const run = runOnPhone(editorServer.home, "android", ANDROID as string);
			const file = join(phoneApp().project, "..", "MainPage.xaml.cs");
			try {
				const record = await phoneRecord(run);
				expect(record).toMatchObject({ platform: "android", app: APP_ID, mode: "connect", restart: false });
				const tools = androidTools();
				const android = new AndroidDevice(exec, tools?.adb ?? "adb", ANDROID as string);
				// The properties that set the agent up are gone once the app has read them, so no other app takes them.
				expect((await android.shell("getprop debug.mono.extra")).trim()).toBe("");

				const attached = await agent.debug<{ attachment: { targets: { kind: string; state: string }[] } }>({
					action: "attach",
					run: { name: "dotnet:PhoneApp/android", dir: run.dir },
				});
				expect(attached.attachment.targets).toEqual([expect.objectContaining({ kind: "phone", state: "attached" })]);
				await agent.debug({
					action: "probe",
					path: file,
					line: tickLine(),
					text: TICK_TEXT,
					expressions: ["ticks"],
					hits: 2,
				});
				const hits = (await agent.until(hitOf("p1"), 2, 120_000)) as Extract<DebugEvent, { kind: "hit" }>[];
				expect(Number(hits[0]?.values.find((value) => value.name === "ticks")?.value)).toBeGreaterThan(0);

				await agent.debug({ action: "detach" });
				await new Promise((resolve) => setTimeout(resolve, 2000));
				expect(await android.pidOf(APP_ID)).toBe(record.pid);

				// And again, on the same app.
				await agent.debug({ action: "attach", run: { name: "dotnet:PhoneApp/android", dir: run.dir } });
				await agent.debug({ action: "probe", path: file, line: tickLine(), text: TICK_TEXT, hits: 1 });
				await agent.until(hitOf("p2"), 1, 120_000);
			} finally {
				run.stop();
			}
		},
	);

	test("is driven by the ui tool: look, type, tap and its log", SLOW, async ({ editorServer }) => {
		const run = runOnPhone(editorServer.home, "android", ANDROID as string);
		try {
			await phoneRecord(run);
			await driveTheApp(ANDROID as string, "Hello, phone");
		} finally {
			run.stop();
			spawnSync(androidTools()?.adb ?? "adb", ["-s", ANDROID as string, "uninstall", APP_ID]);
		}
	});
});

describe.skipIf(!IOS_SIMULATOR)("a MAUI app on an iOS simulator", () => {
	test("runs from its run configuration, and starts again for the debugger", SLOW, async ({ editorServer, agent }) => {
		const run = runOnPhone(editorServer.home, "ios", IOS_SIMULATOR as string);
		const file = join(phoneApp().project, "..", "MainPage.xaml.cs");
		try {
			const record = await phoneRecord(run);
			expect(record).toMatchObject({ platform: "ios", app: APP_ID, mode: "listen", restart: true });
			await agent.debug({ action: "attach", run: { name: "dotnet:PhoneApp/ios", dir: run.dir } });
			await agent.debug({
				action: "probe",
				path: file,
				line: tickLine(),
				text: TICK_TEXT,
				expressions: ["ticks"],
				hits: 2,
			});
			const hits = (await agent.until(hitOf("p1"), 2, 180_000)) as Extract<DebugEvent, { kind: "hit" }>[];
			expect(Number(hits[0]?.values.find((value) => value.name === "ticks")?.value)).toBeGreaterThan(0);
			await agent.debug({ action: "detach" });
			await driveTheApp(IOS_SIMULATOR as string, "Hello, phone");
		} finally {
			run.stop();
			spawnSync("xcrun", ["simctl", "uninstall", IOS_SIMULATOR as string, APP_ID]);
		}
	});
});

/** AXe, from the built package's tool lockfile, into the tests' tools folder. */
async function testAxe(): Promise<string> {
	const tool = readToolLockfile(inject("castroPackage")).tools.axe;
	if (!tool) throw new Error("The tool lockfile has no axe");
	const folder = await ensureTool({ toolsDir: inject("toolsDir"), node: process.execPath }, "axe", tool);
	return join(folder, tool.commands.axe?.path ?? "axe");
}

/** Reads the app's screen, types a name, taps the button, and reads what it logged. */
async function driveTheApp(device: string, greeting: string): Promise<void> {
	const phones = new Phones({ axe: testAxe });
	const progress = () => {};
	const listed = await phones.answer({ action: "devices" }, progress);
	expect(listed.text).toContain(device);
	const looked = await phones.answer({ action: "look", device, text: greeting, timeout: 60 }, progress);
	const ref = (pattern: RegExp) => pattern.exec(looked.text)?.[1];
	const field = ref(/- textbox[^\n]*\[ref=(e\d+)\]/);
	const button = ref(/- button "Click me"[^\n]*\[ref=(e\d+)\]/);
	expect(field, looked.text).toBeDefined();
	expect(button, looked.text).toBeDefined();
	await phones.answer({ action: "logs", device, app: APP_ID }, progress);
	const typed = await phones.answer({ action: "act", device, ref: field, do: "type", text: "Ada" }, progress);
	expect(typed.text).toContain("Typed");
	const tapped = await phones.answer({ action: "act", device, ref: button, do: "click" }, progress);
	expect(tapped.text).toContain("Clicked 1 by Ada");
	const shot = await phones.answer({ action: "screenshot", device }, progress);
	expect("image" in shot && shot.image.length).toBeGreaterThan(1000);
	const deadline = Date.now() + 30_000;
	let logs = "";
	while (!logs.includes("castro-phone-test clicked 1 by Ada") && Date.now() < deadline) {
		logs += (await phones.answer({ action: "logs", device, app: APP_ID }, progress)).text;
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	expect(logs).toContain("castro-phone-test clicked 1 by Ada");
}
