// What a session knows of lessons (the spec's "Memory" and "Who writes memory"): the index of the project's accepted
// lessons, fixed as the session starts for its memory section, the context files pi loaded, which a preference may
// change, and the count of the project's proposals waiting, which the footer shows whichever session proposed them. It
// lives at module level, as the session's task does, since pi rebuilds the extension runtime on /reload and as it
// replaces the session.
import { statSync } from "node:fs";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { type LessonIndex, lessonIndex, lessonsDir, listLessons, preferenceFiles } from "../tasks/lessons.ts";
import { taskSession } from "./task-session.ts";

/** How often the count of proposals waiting is checked, for those other sessions propose. */
const CHECK_MS = 2000;

const NO_INDEX: LessonIndex = { text: "", ids: [], left: 0 };

function modified(dir: string): number {
	try {
		return statSync(dir).mtimeMs;
	} catch {
		return -1;
	}
}

/** The count of a project's proposals waiting for review, read again as its folder changes. */
class LessonQueue {
	#dir: string | undefined;
	#count = 0;
	#stamp = -1;
	#timer: NodeJS.Timeout | undefined;
	readonly #listeners = new Set<() => void>();

	get waiting(): number {
		return this.#count;
	}

	watch(project: string | undefined): void {
		this.stop();
		this.#dir = project && lessonsDir(project);
		this.refresh();
		if (!this.#dir) return;
		this.#timer = setInterval(() => {
			if (this.#dir && modified(this.#dir) !== this.#stamp) this.refresh();
		}, CHECK_MS);
		this.#timer.unref();
	}

	stop(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
	}

	/** Counts the proposals waiting now, as after one is proposed or reviewed. */
	refresh(): void {
		const dir = this.#dir;
		this.#stamp = dir ? modified(dir) : -1;
		const count = dir ? listLessons(dir).filter((lesson) => lesson.status === "proposed").length : 0;
		if (count === this.#count) return;
		this.#count = count;
		for (const listener of this.#listeners) listener();
	}

	onChange(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}
}

export const lessonQueue = new LessonQueue();

/** What a session knows of lessons: the index it started with, and the context files pi loaded for it. */
class LessonSession {
	#index: LessonIndex = NO_INDEX;
	#loaded: string[] = [];

	/** The index of accepted lessons in the session's memory, as it started. */
	get index(): LessonIndex {
		return this.#index;
	}

	start(project: string | undefined): void {
		this.#index = project ? lessonIndex(listLessons(lessonsDir(project))) : NO_INDEX;
		lessonQueue.watch(project);
	}

	stop(): void {
		lessonQueue.stop();
	}

	/** The CLAUDE.md and AGENTS.md files pi loaded into the session's system prompt. */
	set loaded(files: string[]) {
		this.#loaded = files;
	}

	/** The files a preference may change. */
	preferenceFiles(): string[] {
		const workspace = taskSession.workspace;
		const repository = workspace ? [workspace.root, workspace.mainCheckout] : [];
		return preferenceFiles(this.#loaded, repository, castroAgentDir());
	}
}

export const lessonSession = new LessonSession();
