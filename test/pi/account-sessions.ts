// What the accounts' tests read of the sandbox's sessions, and the second login they add.
import { globSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Answer {
	role: string;
	provider?: string;
	content?: { type: string; text?: string }[];
	errorMessage?: string;
}

/** The providers that answered in the sandbox's sessions, each with what it said, or the error it failed with. */
export function answers(agentDir: string): { provider?: string; text: string; error?: string }[] {
	return globSync("sessions/**/*.jsonl", { cwd: agentDir }).flatMap((file) =>
		readFileSync(join(agentDir, file), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as { type: string; message?: Answer })
			.filter((entry) => entry.type === "message" && entry.message?.role === "assistant")
			.map((entry) => ({
				provider: entry.message?.provider,
				text: (entry.message?.content ?? []).map((block) => block.text ?? "").join(""),
				...(entry.message?.errorMessage ? { error: entry.message.errorMessage } : {}),
			})),
	);
}

/** The sandbox's session files, the oldest first, each as its entries. */
export function sessions(
	agentDir: string,
): { type: string; id?: string; customType?: string; targetId?: string; details?: Record<string, unknown> }[][] {
	const root = join(agentDir, "sessions");
	return readdirSync(root)
		.flatMap((dir) => readdirSync(join(root, dir)).map((name) => join(root, dir, name)))
		.sort()
		.map((file) =>
			readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line)),
		);
}

export function addLogin(agentDir: string, id: string, key: string): void {
	const auth = join(agentDir, "auth.json");
	const stored = JSON.parse(readFileSync(auth, "utf8")) as Record<string, unknown>;
	writeFileSync(auth, JSON.stringify({ ...stored, [id]: { type: "api_key", key } }));
}
