// What Castro writes into pi's session files, beside pi's own entries, which the session index reads back. Kept apart
// from the code that writes them, which runs inside pi, so the index's scan imports nothing of pi's.

/** The custom entries that record which task a session works on: { id, project, name }, or { id: null } for none. */
export const TASK_ENTRY = "castro-task";
/** The custom messages that tell a session of a background command's end, with its details. */
export const BACKGROUND_MESSAGE = "castro-background";
/** How the result of a bash call begins when the command went to the background rather than ending. */
export const BACKGROUND_STARTED = "Started in the background as ";
export const BACKGROUND_MOVED = "The user moved this command to the background as ";
/** The custom messages that tell the agent that started a run of its end, with details as a background command's. */
export const RUN_MESSAGE = "castro-run";
/** The custom messages that tell the agent what the debugger recorded for it, such as its probes' hits. */
export const DEBUG_MESSAGE = "castro-debug";
/** The custom message that asks the agent for its handoff, which starts the handoff's turn. */
export const HANDOFF_REQUEST = "castro-handoff-request";
/** The custom entry a session that handed off keeps, naming its handoff's file. */
export const HANDOFF_ENTRY = "castro-handed-off";
/** The custom message a continued session starts with: the handoff, with the facts Castro collected. */
export const HANDOFF_MESSAGE = "castro-handoff";
/** The custom message that starts a continued session's first run, as the session before stopped at a limit. */
export const CARRY_ON_MESSAGE = "castro-carry-on";
/** The custom entry holding a new session's briefing, shown folded atop its transcript and never sent to the model. */
export const BRIEFING_ENTRY = "castro-briefing";

/**
 * The details of a background command's end message, as src/agent/background.ts writes them, and of a run's, as
 * src/agent/runs.ts does, whose id is the run's name.
 */
export interface BackgroundEndDetails {
	id: string;
	command: string;
	state: string;
	said: string;
	tail: string;
}
