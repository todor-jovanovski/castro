// The foot, below the message box: where you are at the left, the project, its branch and your place in the editor, and
// at the right what needs you elsewhere and what is left of the subscription. It says as much as there is room for.
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { between, cut, type Line, mark, type Piece, type Row, raw, row, run } from "../../tui/ink.ts";
import { bar, ramp } from "../../tui/light.ts";
import { resetText } from "../../tui/times.ts";
import { fuel } from "../../tui/tones.ts";
import { elapsedShare, type LimitWindow } from "../../usage/limit-windows.ts";
import { ASK_STATUS, EDITOR_STATUS } from "../statuses.ts";
import type { Look } from "./look.ts";

const BAR = 8;
/** From how much of a week or a month is gone on, the foot says when it begins anew. */
const TIGHT = 0.6;

export interface FootFacts {
	/** The project's name, with the folder in it where the session runs in one. */
	place: string;
	/** How many other sessions wait for you, commands run in the background, and lessons wait for review. */
	waiting: number;
	background: number;
	lessons: number;
}

export function footRows(look: Look, facts: FootFacts, wide: number): Row[] {
	const { screen, motion, paint } = look;
	const { tones } = paint;
	const { footerDataProvider } = screen;
	const statuses = new Map(footerDataProvider.getExtensionStatuses());
	const own = (name: string) => {
		const text = statuses.get(name);
		statuses.delete(name);
		return text && stripTerminalSequences(text).trim();
	};
	const asks = own(ASK_STATUS);
	const editor = own(EDITOR_STATUS);
	const branch = footerDataProvider.getGitBranch();
	const air = mark("  ");
	const left: Piece[] = [
		{ line: [air, run(facts.place, tones.muted)], rank: 0 },
		...(branch ? [{ line: [air, run(branch, tones.faint)], rank: 3 }] : []),
		...(asks ? [{ line: [air, run(asks, tones.asks)], rank: 1 }] : []),
		...(editor ? [{ line: [air, run(editor, editor === "unfocused" ? tones.asks : tones.faint)], rank: 5 }] : []),
	];

	// Something that begins to need you comes in with a light, and then stays without one.
	const counted = (name: string, count: number, says: string, ink: typeof tones.asks, rank: number): Piece[] => {
		const lit = motion.settled(`foot:${name}`, count, 700);
		if (count === 0) return [];
		return [
			{ line: [run(says, ramp(tones.text, ink)(lit))], rank },
			{ line: [run(` /${name}`, tones.faint)], rank: 7 },
			{ line: [air], rank },
		];
	};
	const { waiting, background, lessons } = facts;
	const { known } = look;
	const right: Piece[] = [
		...counted("sessions", waiting, `● ${waiting} waiting for you`, tones.asks, 1),
		...counted("background", background, `▸ ${background} in the background`, tones.muted, 2),
		...counted("lessons", lessons, `✎ ${lessons} to review`, tones.muted, 6),
		...(known?.tokens ?? []).map((tokens, index) => ({ line: [run(tokens, tones.faint), air], rank: 8 + index })),
		...(known?.cost ? [{ line: [run(`$${known.cost.toFixed(2)}`, tones.muted), air], rank: 5 }] : []),
		...(known?.windows ?? []).map((window, index) => ({
			line: [...meter(look, window), air],
			rank: index === 0 ? 2 : 4,
		})),
	];
	const rows = [between(left, right, wide)];
	// What extensions say of themselves has a line of its own, as there is no telling how long it is.
	const others = [...statuses.values()].map((status) => status.replace(/[\r\n\t]/g, " ").trim()).filter(Boolean);
	if (others.length > 0) rows.push(row(cut([air, raw(others.join("  "))], wide - 1)));
	return rows;
}

/** A limit window: how much of it is used, how far the time in it is gone behind that, and when it begins anew. */
function meter({ motion, paint }: Look, window: LimitWindow): Line {
	const { tones } = paint;
	const now = Date.now();
	const used = motion.glide(`meter:${window.label}`, window.used / 100, 900, 0);
	const says = window.resetsAt !== undefined && (window.kind === "session" || used >= TIGHT);
	return [
		run(`${window.label} `, tones.faint),
		...bar(used, BAR, { used: fuel(tones, used), gone: tones.faint, rest: tones.line }, elapsedShare(window, now)),
		run(` ${Math.round(used * 100)}%`, tones.muted),
		...(says ? [run(` ${resetText(window.resetsAt as number, now)}`, tones.faint)] : []),
	];
}
