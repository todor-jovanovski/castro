// The scan of pi's session files on a worker thread, so the agent's terminal never stalls on it. The build emits this
// as an entry of its own beside pi's bundle (build/castro-build-hooks.ts); it imports nothing of pi's.
import { parentPort, workerData } from "node:worker_threads";
import { scanSessions } from "./scan.ts";

const { home, sessionsDir } = workerData as { home: string; sessionsDir: string };
parentPort?.postMessage(await scanSessions({ home, sessionsDir }));
