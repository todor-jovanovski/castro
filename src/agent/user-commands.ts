// Your ! commands, as they start and end, for what tells the session's own doings from what happens elsewhere in its
// checkout, such as a branch switch (src/agent/branch-watch.ts). Castro runs them through the user_bash event
// (src/agent/package-environment.ts), which says when one starts but not when it ends.

export interface UserCommandListener {
	started(): void;
	ended(): void;
}

const listeners = new Set<UserCommandListener>();

/** Calls back as each of your ! commands starts and ends; returns how to stop. */
export function onUserCommand(listener: UserCommandListener): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Runs one of your ! commands, telling the listeners as it starts and ends. */
export async function aroundUserCommand<T>(run: () => Promise<T>): Promise<T> {
	for (const listener of listeners) listener.started();
	try {
		return await run();
	} finally {
		for (const listener of listeners) listener.ended();
	}
}
