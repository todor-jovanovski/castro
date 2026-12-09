import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { Paint, palette } from "../tui/palette.ts";
import { HistoryView } from "./history-view.ts";
import type { HistoryMessage } from "./messages.ts";
import { historyQuery } from "./query.ts";
import type { HistoryResults, SessionHit } from "./search.ts";
import { emptyDigest } from "./session-facts.ts";
import type { SessionMatches } from "./session-index.ts";

const paint = new Paint(palette("dark"), "truecolor");
const NOW = 10 * 3_600_000;

function hit(id: string, line: string, hours: number, entries: string[]): SessionHit {
	const session: SessionMatches = {
		num: 1,
		file: `/s/${id}.jsonl`,
		id,
		project: "/p/shop",
		active: NOW - hours * 3_600_000,
		digest: { ...emptyDigest(), line, tasks: id === "a" ? ["t1"] : [] },
		count: entries.length,
		latest: NOW - hours * 3_600_000,
	};
	return {
		session,
		matches: entries.map((entry, index) => ({
			entry,
			offset: index * 100,
			length: 100,
			time: session.latest,
			snippet: `connection reset in ${entry}`,
			kind: "output",
		})),
	};
}

function view(words = "") {
	const searches: { words: string; all: boolean }[] = [];
	const resumed: string[] = [];
	let closed = false;
	const messages: HistoryMessage[] = [
		{ entry: "a0", kind: "you", text: "Deploy it" },
		{ entry: "a1", kind: "call", text: "bash: npm run deploy" },
		{ entry: "a2", kind: "output", text: "Error: connection reset by peer", failed: true },
		{ entry: "a3", kind: "agent", text: "The deploy failed; retrying" },
	];
	const component = new HistoryView({
		source: {
			ready: async () => {},
			search: (typed, all): HistoryResults | undefined => {
				searches.push({ words: typed, all });
				const query = historyQuery(typed, { prefix: true });
				if (!query) return undefined;
				const hits = typed.includes("nothing")
					? []
					: [hit("a", "Fixed the deploy", 1, ["a2", "a0"]), hit("b", "Looked at the cart", 30, ["b5"])];
				return { query, hits, sessions: hits.length };
			},
			messages: async (file) => (file === "/s/a.jsonl" ? messages : []),
			taskName: (_project, id) => (id === "t1" ? "deploy" : undefined),
			projectName: () => "shop",
		},
		resume: async (session) => {
			resumed.push(session.id);
			return { close: true };
		},
		project: "shop",
		words,
		all: false,
		paint: () => paint,
		requestRender: () => {},
		close: () => {
			closed = true;
		},
		height: () => 30,
		now: () => NOW,
	});
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
	const screen = () => component.render(120).map(stripTerminalSequences).join("\n");
	const press = async (key: string) => {
		component.handleInput(key);
		await settle();
	};
	return { component, searches, resumed, screen, press, settle, closed: () => closed };
}

describe("/history", () => {
	it("searches what it was given once the sessions are indexed, listing matches under their session", async () => {
		const { screen, settle, searches } = view("connection reset");
		await settle();
		const shown = screen();
		expect(searches).toEqual([{ words: "connection reset", all: false }]);
		expect(shown).toContain("castro history");
		expect(shown).toContain("shop · 2 sessions");
		expect(shown).toMatch(/1h ago {2}deploy {2}Fixed the deploy +2 matches/);
		expect(shown).toMatch(/▌ output {2}connection reset in a2/);
		expect(shown).toMatch(/yesterday {2}Looked at the cart +1 match/);
		expect(shown).toContain("enter resume");
	});

	it("shows the messages around the selected match, and moves between matches", async () => {
		const { screen, press, settle, component } = view("connection reset");
		await settle();
		screen();
		await settle();
		const shown = screen();
		expect(shown).toMatch(/call {5}bash: npm run deploy/);
		expect(shown).toMatch(/output {3}Error: connection reset by peer/);
		expect(shown).toMatch(/agent {4}The deploy failed; retrying/);
		await press("\x1b[B");
		expect(component.selected?.match.entry).toBe("a0");
		await press("\x1b[B");
		expect(component.selected?.match.entry).toBe("b5");
		await press("\x1b[B");
		expect(component.selected?.match.entry).toBe("b5");
		await press("\x1b[A");
		expect(component.selected?.match.entry).toBe("a0");
	});

	it("searches again as you type, in every project with tab, and says when nothing matches", async () => {
		const { screen, press, settle, searches, component } = view();
		await settle();
		expect(screen()).toContain("Type words to search this project's sessions.");
		for (const key of "nothing") await press(key);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(searches.at(-1)).toEqual({ words: "nothing", all: false });
		expect(screen()).toContain("No session matches.");
		await press("\t");
		expect(component.all).toBe(true);
		expect(searches.at(-1)).toEqual({ words: "nothing", all: true });
		expect(screen()).toContain("every project · 0 sessions");
	});

	it("resumes the selected match's session with enter, and closes with escape", async () => {
		const { press, settle, resumed, closed } = view("connection reset");
		await settle();
		await press("\x1b[B");
		await press("\x1b[B");
		await press("\r");
		expect(resumed).toEqual(["b"]);
		expect(closed()).toBe(true);
		const other = view();
		await other.press("\x1b");
		expect(other.closed()).toBe(true);
	});
});
