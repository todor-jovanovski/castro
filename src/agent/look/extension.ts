// The part of the look that is an extension of pi's: it tells the look what the session is and does, by pi's events, so
// the landing knows the project's tasks, the message box the turn's time and plan, and the foot what waits elsewhere;
// and it keeps with each turn's end what the turn came to and how long its thoughts took.
import { execFile } from "node:child_process";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, stripTerminalSequences } from "@earendil-works/pi-tui";
import { piVersion } from "../../build-info.ts";
import { castermPlace } from "../../casterm/api.ts";
import { thisBuild } from "../../cli/version.ts";
import { ago } from "../../history/briefing.ts";
import { sessionLine } from "../../history/session-facts.ts";
import { goToSession } from "../../sessions/actions.ts";
import { titleOf } from "../../sessions/overview.ts";
import { goal, openTasks, progress, type Task } from "../../tasks/tasks.ts";
import { counted, parseDiff } from "../../tui/change.ts";
import { keySign } from "../../tui/key-signs.ts";
import { MOVE_TO_BACKGROUND, TOGGLE_ASK, TOGGLE_UNFOCUSED } from "../agent-keys.ts";
import { editorHasFocus } from "../agent-tui.ts";
import { backgroundCommands } from "../background-tools.ts";
import { Elsewhere } from "../elsewhere.ts";
import { lessonQueue } from "../lesson-session.ts";
import { onRecentSessions } from "../memory.ts";
import { currentOpenSession, onOpenSessionChange } from "../open-session.ts";
import { isOwnOverlay } from "../own-overlays.ts";
import { taskSession } from "../task-session.ts";
import { onLimitWindowsChange } from "../usage-tracking.ts";
import type { About, HomeTask } from "./landing.ts";
import { currentLook, type Look, type Plan } from "./look.ts";
import { Noted } from "./noted.ts";
import { TURN_ENTRY } from "./page.ts";
import type { TurnEnd } from "./parts.ts";
import type { AssistantMessage } from "./pi-screen.ts";
import { askAboutPictures } from "./pictures.ts";
import type { KeptThoughts } from "./thoughts.ts";

/** At most how many open tasks and latest sessions the landing shows. */
const MOST_TASKS = 5;
const MOST_SESSIONS = 3;

/** What a turn's entry in the session keeps. */
interface KeptTurn extends TurnEnd {
	thoughts?: KeptThoughts;
}

/** The turn that goes on: when it started, what it did so far, and how long it waited for you. */
class Turn {
	readonly #started = Date.now();
	#waited = 0;
	#waiting: number | undefined;
	steps = 0;
	added = 0;
	removed = 0;
	readonly files = new Set<string>();
	isFailed = false;

	/** How long it has worked. */
	get ms(): number {
		const now = Date.now();
		return now - this.#started - this.#waited - (this.#waiting === undefined ? 0 : now - this.#waiting);
	}

	waits(isWaiting: boolean): void {
		if (isWaiting) this.#waiting ??= Date.now();
		else if (this.#waiting !== undefined) {
			this.#waited += Date.now() - this.#waiting;
			this.#waiting = undefined;
		}
	}

	/** Counts a step, and what it changed. */
	did(tool: string, args: Record<string, unknown>, details: unknown, isError: boolean): void {
		this.steps++;
		if (isError || typeof args.path !== "string") return;
		if (tool === "edit") {
			const { added, removed } = counted(parseDiff((details as { diff?: string } | undefined)?.diff ?? ""));
			this.added += added;
			this.removed += removed;
		} else if (tool === "write" && typeof args.content === "string") {
			this.added += args.content === "" ? 0 : args.content.replace(/\n$/, "").split("\n").length;
		} else return;
		this.files.add(args.path);
	}
}

function homeTask(task: Task, now: number): HomeTask {
	const { done, total } = progress(task);
	return { name: task.name, done, total, goal: goal(task) || "no goal yet", when: ago(task.worked, now) };
}

/** The open tasks, that of the branch first, then by when they were last worked on. */
function homeTasks(): HomeTask[] {
	const { project, branch } = taskSession;
	if (!project) return [];
	const rank = (task: Task) => (branch !== undefined && task.branches.includes(branch) ? 0 : 1);
	const now = Date.now();
	return openTasks(project)
		.sort((a, b) => rank(a) - rank(b) || b.worked - a.worked)
		.slice(0, MOST_TASKS)
		.map((task) => homeTask(task, now));
}

/** Your first name, as git has it. */
function firstName(cwd: string): Promise<string | undefined> {
	return new Promise((resolve) => {
		execFile("git", ["config", "user.name"], { cwd, timeout: 3000 }, (error, stdout) => {
			const [name] = error ? [] : (stdout.match(/\p{L}[\p{L}'-]*/u) ?? []);
			resolve(name && name.charAt(0).toUpperCase() + name.slice(1));
		});
	});
}

/** What stands at the box's edge: the session's task with its plan's progress, or else its name or its title. */
function planOf(ctx: ExtensionContext): Plan | undefined {
	const { task, session } = currentOpenSession() ?? {};
	const label = task?.label;
	const [, name, done, total] = (label && /^(.*) (\d+)\/(\d+)$/.exec(label)) || [];
	if (name) return { name, done: Number(done), total: Number(total) };
	const named = label ?? ctx.sessionManager.getSessionName();
	if (named) return { name: named, done: 0, total: 0 };
	return session?.title ? { name: session.title, done: 0, total: 0, isTitle: true } : undefined;
}

/** The keys and what Castro loaded, which the landing shows when you ask for more. */
function aboutCastro(look: Look): About {
	const { key, screen } = look;
	const keys: [string, string][] = [
		[key("app.interrupt"), "stops the agent"],
		[key("app.clear"), "clears the box, and twice quits"],
		["/", "commands: /task, /sessions, /review, /usage and more"],
		["! and !!", "a shell command, with !! kept from the agent"],
		[key("app.message.followUp"), "sends a message for when the turn is over"],
		[key("app.thinking.toggle"), "opens and folds thoughts"],
		[key("app.tools.expand"), "opens and folds what steps found"],
		[key("app.model.select"), "another model or account"],
		[key("app.thinking.cycle"), "how much it thinks"],
		[key("app.editor.external"), "the message in your editor"],
		[keySign(MOVE_TO_BACKGROUND), "moves the command that runs to the background"],
		[keySign(TOGGLE_ASK), "asks you before each edit, or no longer"],
	];
	if (castermPlace()) keys.push([keySign(TOGGLE_UNFOCUSED), "keeps where you are in the editor to yourself"]);
	const loaded = screen.loadedResourcesContainer.children.flatMap((child): [string, string][] => {
		if (!("setExpanded" in child)) return [];
		// Folded it is a list of names, and else of paths.
		(child as { setExpanded(expanded: boolean): void }).setExpanded(false);
		const [head = "", ...rest] = child.render(400).map((line) => stripTerminalSequences(line).trim());
		return [[head.replace(/^\[|\]$/g, ""), rest.filter(Boolean).join(" ")]];
	});
	return {
		title: `Castro ${thisBuild()}  ·  pi ${piVersion}`,
		lines: [...keys, ...(loaded.length > 0 ? ([["", ""], ...loaded] as [string, string][]) : [])],
	};
}

/** Takes ↑, ↓, Enter and Esc on the landing, where the empty message box has no use for them. */
function landingKeys(look: Look, data: string): boolean {
	const { landing, screen } = look;
	if (!look.isLanding || isKeyRelease(data) || !editorHasFocus() || look.isWriting) return false;
	const { task } = landing;
	const step = matchesKey(data, "down") ? 1 : matchesKey(data, "up") ? -1 : undefined;
	if (step) {
		if (!landing.goTo(step)) return false;
	} else if (task === undefined) return false;
	else if (matchesKey(data, "escape")) landing.task = undefined;
	else if (matchesKey(data, "enter")) {
		const hint = look.landingHint;
		const chosen = landing.home.tasks[task];
		if (!hint || !chosen) return false;
		void carryOn(look, chosen.name, hint);
	} else {
		// Whatever else you press is for the message box.
		landing.task = undefined;
		return false;
	}
	screen.ui.requestRender();
	return true;
}

/** Makes a task the session's, and has the agent carry on with it. */
async function carryOn(look: Look, name: string, message: string): Promise<void> {
	const { project } = taskSession;
	const task = project && openTasks(project).find((each) => each.name === name);
	try {
		if (task && taskSession.current()?.id !== task.id) await taskSession.switchTo(task, "you");
	} catch (error) {
		look.told("error", (error as Error).message);
		return;
	}
	const editor = look.screen.editor as { onSubmit?: (text: string) => void };
	editor.onSubmit?.(message);
}

export function castroLook(pi: ExtensionAPI): void {
	let turn: Turn | undefined;
	const args = new Map<string, Record<string, unknown>>();
	let stops: (() => void)[] = [];
	const stopAll = () => {
		for (const stop of stops) stop();
		stops = [];
	};

	// It draws nothing itself: the page draws the turn's end where the entry is.
	pi.registerEntryRenderer<KeptTurn>(TURN_ENTRY, () => new Noted({ name: "" }));

	pi.on("session_start", (_event, ctx) => {
		stopAll();
		turn = undefined;
		const look = currentLook();
		if (!look || ctx.mode !== "tui") return;
		look.newSession({ pi, ctx });
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type === "custom" && entry.customType === TURN_ENTRY)
				look.clock.keep((entry.data as KeptTurn | undefined)?.thoughts ?? {});
		}
		// pi's own spinner is not drawn, so it need not turn.
		ctx.ui.setWorkingIndicator({ frames: [""] });
		const render = () => look.screen.ui.requestRender();
		const planned = () => {
			look.plan = planOf(ctx);
			look.facts.forget();
			render();
		};
		planned();
		look.about = () => aboutCastro(look);
		look.landing.home = { ...look.landing.home, tasks: homeTasks(), recent: [] };
		void firstName(ctx.cwd).then((you) => {
			if (you) look.landing.home = { ...look.landing.home, you };
			render();
		});
		const elsewhere = new Elsewhere((began) => {
			if (began) {
				look.dock.tell(titleOf(began), began.detail ?? "It waits for your answer", () => {
					void goToSession(began).then((went) => {
						if (!went.there && went.said) look.told("said", went.said);
					});
				});
			}
			render();
		});
		look.footFacts = () => ({
			waiting: elsewhere.waiting,
			background: backgroundCommands().running(),
			lessons: lessonQueue.waiting,
		});
		stops = [
			() => elsewhere.dispose(),
			onOpenSessionChange(planned),
			backgroundCommands().onChange(render),
			lessonQueue.onChange(render),
			onLimitWindowsChange(planned),
			onRecentSessions((sessions) => {
				const now = Date.now();
				const recent = sessions
					.slice(0, MOST_SESSIONS)
					.map((session) => ({ when: ago(session.active, now), did: sessionLine(session.digest) }));
				look.landing.home = { ...look.landing.home, recent };
				render();
			}),
			askAboutPictures(look.screen, (listen) => ctx.ui.onTerminalInput(listen)),
			ctx.ui.onTerminalInput((data) => {
				look.motion.touch();
				return landingKeys(look, data) ? { consume: true } : undefined;
			}),
		];
	});
	pi.on("session_shutdown", () => {
		stopAll();
		const look = currentLook();
		if (look) look.session = undefined;
	});

	const known = (_event: unknown, ctx: ExtensionContext) => {
		const look = currentLook();
		if (!look?.session) return;
		look.session = { pi, ctx };
		look.facts.forget();
	};
	pi.on("model_select", known);
	pi.on("thinking_level_select", known);
	pi.on("turn_end", known);

	pi.on("agent_start", (event, ctx) => {
		known(event, ctx);
		turn ??= new Turn();
		const look = currentLook();
		if (look) look.turnTime = () => turn?.ms ?? 0;
	});
	pi.on("message_update", (event) => {
		if (event.message.role === "assistant") currentLook()?.clock.written(event.message as unknown as AssistantMessage);
	});
	pi.on("message_end", (event) => {
		if (event.message.role !== "assistant") return;
		if (turn) turn.isFailed = event.message.stopReason === "error";
		currentLook()?.clock.written(event.message as unknown as AssistantMessage, true);
	});
	pi.on("tool_execution_start", (event) => {
		if (!event.parentToolCallId) args.set(event.toolCallId, (event.args ?? {}) as Record<string, unknown>);
	});
	pi.on("tool_execution_end", (event) => {
		const given = args.get(event.toolCallId);
		args.delete(event.toolCallId);
		if (given) turn?.did(event.toolName, given, event.result?.details, event.isError);
	});
	const waits = (kind: string, isWaiting: boolean) => {
		if (isOwnOverlay(kind)) return;
		turn?.waits(isWaiting);
		const look = currentLook();
		if (look) look.isWaiting = isWaiting;
	};
	pi.on("ui_prompt_start", (event) => waits(event.kind, true));
	pi.on("ui_prompt_end", (event) => waits(event.kind, false));
	pi.on("agent_settled", (event, ctx) => {
		known(event, ctx);
		const ended = turn;
		turn = undefined;
		args.clear();
		const look = currentLook();
		if (!ended || !look || ctx.mode !== "tui") return;
		look.turnTime = undefined;
		look.hasFailed = ended.isFailed && !event.aborted;
		look.turnsEnded++;
		const thoughts = look.clock.take();
		pi.appendEntry<KeptTurn>(TURN_ENTRY, {
			ms: Math.round(ended.ms),
			steps: ended.steps,
			files: ended.files.size,
			added: ended.added,
			removed: ended.removed,
			...(event.aborted ? { isStopped: true } : ended.isFailed ? { isFailed: true } : {}),
			...(Object.keys(thoughts).length > 0 ? { thoughts } : {}),
		});
	});
}
