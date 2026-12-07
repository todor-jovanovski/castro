// Where a session's handoff is kept, apart from the rest of handoffs so the scan of the session files, which deletes a
// handoff with its session when you set how long sessions are kept, imports nothing of pi's.
import { join } from "node:path";

/** Where a session's handoff is kept: in the project's folder, by the id of the session that wrote it. */
export function handoffFile(project: string, sessionId: string): string {
	return join(project, "handoffs", `${sessionId}.md`);
}
