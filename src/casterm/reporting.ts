// The agent's state in Casterm's sidebar and tabs, with the command that resumes its session after a restart. Casterm
// reads other agents' state off their screens; Castro's own word is exact and says what it asks.
import type { PaneChannel, Report } from "../herdr/agent-reporting.ts";
import { log } from "../log.ts";
import { CastermApi, type CastermPlace } from "./api.ts";

export class CastermChannel implements PaneChannel {
	readonly #api: CastermApi;
	readonly #pane: number;
	/** The session's title, which stands for what the agent does while it asks nothing. */
	#title: string | undefined;
	#last: Extract<Report, { kind: "state" }> | undefined;
	/** Reports go one after the other, so an older state never lands on a newer one. */
	#sent: Promise<void> = Promise.resolve();
	onError: ((message: string) => void) | undefined;

	constructor(place: CastermPlace) {
		this.#api = new CastermApi(place.socket);
		this.#pane = place.pane;
	}

	send(report: Report): void {
		void this.sendLast(report);
	}

	sendLast(report: Report): Promise<void> {
		if (report.kind === "title") this.#title = report.title;
		if (report.kind === "state") this.#last = report;
		const params = report.kind === "release" ? { state: "idle" } : this.#params();
		if (params) {
			this.#sent = this.#sent
				.then(() => this.#api.request<void>("report", { pane: this.#pane, name: "castro", ...params }))
				.catch((error: Error) => {
					log("casterm", error.message);
					this.onError?.(error.message);
				});
		}
		return this.#sent;
	}

	#params(): Record<string, unknown> | undefined {
		if (!this.#last) return undefined;
		const { state, message, session } = this.#last;
		return { state, message: message ?? this.#title, resume: session?.resumeArgv };
	}
}
