// The agent's side of background commands (CONTEXT.md): bash's run_in_background, which starts a command in the
// background, the foreground commands you move there, and the background tool, with which the agent lists them, reads
// their output, waits on them and stops them. Their end reaches the agent as a message (src/agent/background.ts).
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-ai";
import {
	type AgentToolResult,
	type BashOperations,
	type BashToolDetails,
	createBashToolDefinition,
	DEFAULT_MAX_BYTES,
	type ExtensionContext,
	getShellConfig,
	type SettingsManager,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type BackgroundCommand, BackgroundCommands, type CommandSpec } from "../background/commands.ts";
import { describeCommand, lastLines, plainOutput } from "../background/describe.ts";
import { BACKGROUND_MOVED, BACKGROUND_STARTED } from "../history/entries.ts";
import { agentActionKeys } from "./agent-keys.ts";

let commands: BackgroundCommands | undefined;

/** This agent's background commands, which live as long as it does, across its sessions and reloads. */
export function backgroundCommands(): BackgroundCommands {
	commands ??= new BackgroundCommands(join(tmpdir(), "castro-background"));
	return commands;
}

/** The background commands whose end the agent waits on with the background tool, which tells it of the end itself. */
export const waitedOn = new Set<string>();

/** The modes whose agent outlives a prompt, so a command in the background can report back to it. */
function keepsRunning(ctx: ExtensionContext): boolean {
	return ctx.mode === "tui" || ctx.mode === "rpc";
}

/** How long before the agent says how to move a foreground command to the background. */
const HINT_AFTER_MS = 2000;
/** How many lines of a command's output the agent gets as it moves or ends. */
const LAST_LINES = 20;
const DEFAULT_WAIT_SECONDS = 600;

export interface ShellSettings {
	settings: () => SettingsManager;
	/** The environment a command runs in, from the one pi gives it. */
	environment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

function text(value: string, structured?: JsonObject): AgentToolResult<BashToolDetails | undefined> {
	return {
		content: [{ type: "text", text: value }],
		details: undefined,
		...(structured ? { structuredContent: structured } : {}),
	};
}

/** The key that moves a command to the background, as the agent's key file has it. */
function moveKey(): string | undefined {
	return agentActionKeys("move-to-background")[0];
}

function movedText(command: BackgroundCommand): string {
	const tail = lastLines(plainOutput(backgroundCommands().tail(command.id)), LAST_LINES);
	return [
		`${BACKGROUND_MOVED}${command.id}, where it runs on; its end will reach you as a message.`,
		"Go on with your work, or end your turn; use the background tool to read its output, wait on it or stop it.",
		tail ? `Its output so far:\n${tail}` : "It wrote no output so far.",
		`Full output: ${command.log}`,
	].join("\n");
}

const BACKGROUND_PARAMETER =
	"Run the command in the background, for a command that takes long, such as a test suite, a build, a dev server or a wait on CI: the call returns at once with the command's id, and its end reaches you as a message";

/** What a caller adds to how a command runs, as the debug tool's run adds the debugger's environment. */
export interface CommandHooks {
	/** Changes the environment the command runs in, after it was made the one castro was started with. */
	environment?: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
	/** Called once the command's shell started, with its process. */
	started?: (pid: number) => void;
	/** Called once the command runs in the background, started there or moved there by you. */
	inBackground?: (command: BackgroundCommand) => void;
	/** Called once the command ended, wherever it ran. */
	ended?: () => void;
}

type BashExecute = ToolDefinition<ReturnType<typeof bashParameters>, BashToolDetails | undefined>["execute"];

/**
 * Runs a command as the bash tool does: through pi's bash tool, in the environment castro was started with, in the
 * foreground until you move it to the background, or in the background from the start.
 */
export async function runCommand(
	shell: ShellSettings,
	toolCallId: string,
	params: { command: string; timeout?: number; run_in_background?: boolean },
	signal: Parameters<BashExecute>[2],
	onUpdate: Parameters<BashExecute>[3],
	ctx: Parameters<BashExecute>[4],
	hooks: CommandHooks = {},
): Promise<AgentToolResult<BashToolDetails | undefined>> {
	const { run_in_background: inBackground, ...bashParams } = params;
	const settings = shell.settings();
	const shellConfig = getShellConfig(settings.getShellPath());
	const session = ctx.sessionManager.getSessionId();
	const environment = (env: NodeJS.ProcessEnv) => {
		const callers = shell.environment(env);
		return hooks.environment ? hooks.environment(callers) : callers;
	};
	const bash = (operations: BashOperations) =>
		// Built for each command, from the settings as they are, as pi builds its own bash tool.
		createBashToolDefinition(ctx.cwd, {
			commandPrefix: settings.getShellCommandPrefix(),
			shellPath: settings.getShellPath(),
			spawnHook: (context) => ({ ...context, env: environment(context.env) }),
			operations,
		});
	const spec = (run: string, cwd: string, env: NodeJS.ProcessEnv | undefined): CommandSpec => ({
		command: bashParams.command,
		run,
		cwd,
		env: env ?? process.env,
		shell: shellConfig,
		session,
	});

	if (inBackground && keepsRunning(ctx)) {
		// pi's tool prepares the command, its prefix and environment; it then starts in the background instead.
		let prepared: CommandSpec | undefined;
		await bash({
			exec: async (run, cwd, options) => {
				prepared = spec(run, cwd, options.env);
				return { exitCode: 0 };
			},
		}).execute(toolCallId, bashParams, signal, undefined, ctx);
		if (!prepared) throw new Error("The command could not be prepared to run in the background");
		const started = backgroundCommands().start(prepared, bashParams.timeout);
		if (started.state === "failed") throw new Error(`The command did not start: ${started.error}`);
		if (started.pid) hooks.started?.(started.pid);
		hooks.inBackground?.(started);
		void backgroundCommands()
			.whenEnded(started.id)
			?.then(() => hooks.ended?.());
		const said = [
			`${BACKGROUND_STARTED}${started.id}; its end will reach you as a message.`,
			"Go on with your work, or end your turn; use the background tool to read its output, wait on it or stop it.",
			`Full output: ${started.log}`,
		].join("\n");
		return text(said, { output: said, truncated: false, exit_code: 0, wall_time_seconds: 0 });
	}

	let movedResolve: (command: BackgroundCommand) => void = () => {};
	const moved = new Promise<BackgroundCommand>((resolve) => {
		movedResolve = resolve;
	});
	let hasMoved = false;
	let hint: NodeJS.Timeout | undefined;
	const operations: BashOperations = {
		exec: (run, cwd, options) => {
			const foreground = backgroundCommands().runForeground(spec(run, cwd, options.env), options);
			if (foreground.pid) hooks.started?.(foreground.pid);
			void foreground.moved.then((command) => {
				hooks.inBackground?.(command);
				movedResolve(command);
			});
			const ended = () => hooks.ended?.();
			void foreground.done.then(ended, ended);
			const key = moveKey();
			if (ctx.mode === "tui" && key) {
				hint = setTimeout(
					() => ctx.ui.setWorkingMessage(`Working (${key} moves the command to the background)`),
					HINT_AFTER_MS,
				);
			}
			return foreground.done;
		},
	};
	const guarded: typeof onUpdate = onUpdate && ((update) => (hasMoved ? undefined : onUpdate(update)));
	const execution = bash(operations).execute(toolCallId, bashParams, signal, guarded, ctx);
	try {
		const outcome = await Promise.race([
			execution.then((result) => ({ result })),
			moved.then((command) => ({ command })),
		]);
		if ("result" in outcome) return outcome.result;
		hasMoved = true;
		// It runs on; what pi's tool makes of its end no one reads.
		execution.catch(() => {});
		const said = movedText(outcome.command);
		return text(said, { output: said, truncated: false, exit_code: 0, wall_time_seconds: 0 });
	} finally {
		clearTimeout(hint);
		if (hint && !backgroundCommands().hasForeground()) ctx.ui.setWorkingMessage();
	}
}

/**
 * pi's bash tool, with Castro's run_in_background and the move of a foreground command to the background, running each
 * command in the environment castro was started with.
 */
function bashParameters() {
	return Type.Object({
		...createBashToolDefinition(process.cwd()).parameters.properties,
		run_in_background: Type.Optional(Type.Boolean({ description: BACKGROUND_PARAMETER })),
	});
}

export function bashWithBackground(
	shell: ShellSettings,
): ToolDefinition<ReturnType<typeof bashParameters>, BashToolDetails | undefined> {
	const base = createBashToolDefinition(process.cwd());
	const parameters = bashParameters();
	return {
		...base,
		description: `${base.description} Set run_in_background for a command that takes long; the background tool reads, waits on and stops it.`,
		promptGuidelines: [
			...(base.promptGuidelines ?? []),
			"Run commands that take long, such as a full test suite, a build, a dev server or a wait on CI (gh pr checks --watch, gh run watch), with bash's run_in_background, then go on with other work or end your turn: their end reaches you as a message. Never wait on one by polling.",
		],
		parameters,
		// pi's tool selection still decides whether bash is active: by default it is, while --no-builtin-tools, --tools
		// and the defaultTools setting can leave it out, which a tool that registering activates would override.
		defaultActive: false,
		execute: (toolCallId, params, signal, onUpdate, ctx) =>
			runCommand(shell, toolCallId, params, signal, onUpdate, ctx),
	};
}

const backgroundParameters = Type.Object({
	action: Type.Unsafe<"list" | "output" | "wait" | "stop">({
		type: "string",
		enum: ["list", "output", "wait", "stop"],
		description:
			"list: every background command with its state; output: what a command wrote since you last read it; wait: wait until a command ends, then its new output; stop: stop a command",
	}),
	id: Type.Optional(Type.String({ description: "The command's id, as bg1; output, wait and stop need it" })),
	timeout: Type.Optional(
		Type.Number({ description: `For wait: how many seconds to wait at most, ${DEFAULT_WAIT_SECONDS} by default` }),
	),
});

/** What a command wrote since the agent last read it, with how it stands. */
function outputText(command: BackgroundCommand): string {
	const read = backgroundCommands().readNew(command.id, DEFAULT_MAX_BYTES);
	const output = plainOutput(read?.text ?? "");
	const skipped = read?.skipped ? `[${read.skipped} earlier bytes are in ${command.log}]\n` : "";
	return [
		describeCommand(command, Date.now()),
		output ? `New output:\n${skipped}${output}` : "No new output.",
		`Full output: ${command.log}`,
	].join("\n");
}

/** The background tool: lists the agent's background commands, reads their output, waits on them and stops them. */
export function backgroundTool(): ToolDefinition<typeof backgroundParameters> {
	return {
		name: "background",
		label: "background",
		description:
			"List the commands running in the background, read what one wrote since you last read it, wait until one ends, or stop one. Start one with bash's run_in_background; its end reaches you as a message without asking.",
		promptSnippet: "List, read, wait on and stop the commands running in the background",
		parameters: backgroundParameters,
		async execute(_toolCallId, params, signal) {
			const commands = backgroundCommands();
			if (params.action === "list") {
				const listed = commands.list();
				const now = Date.now();
				return text(
					listed.length === 0
						? "No commands run in the background."
						: listed.map((command) => describeCommand(command, now)).join("\n"),
				);
			}
			if (!params.id) throw new Error(`${params.action} needs the command's id, as bg1`);
			const command = commands.get(params.id);
			if (!command) throw new Error(`There is no background command ${params.id}; list shows them`);
			switch (params.action) {
				case "output":
					return text(outputText(command));
				case "wait": {
					const seconds = params.timeout ?? DEFAULT_WAIT_SECONDS;
					waitedOn.add(command.id);
					try {
						const ended = await commands.wait(command.id, seconds * 1000, signal);
						const now = commands.get(command.id) ?? command;
						const why = ended
							? ""
							: signal?.aborted
								? "Stopped waiting; it runs on.\n"
								: `Still running after ${seconds}s.\n`;
						return text(`${why}${outputText(now)}`);
					} finally {
						waitedOn.delete(command.id);
					}
				}
				case "stop": {
					const stopped = await commands.stop(command.id, "agent");
					return text(stopped ? outputText(stopped) : `There is no background command ${params.id}`);
				}
			}
		},
	};
}
