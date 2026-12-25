// Pictures on the page, which the terminal draws over the lines pi leaves empty for them. Two things about it pi takes
// for granted, and Castro asks. Whether it draws them: pi goes by the terminal's name, and Casterm's builds of before the
// end of December 2026 refuse the PNGs pictures are sent as, which left a hole where each should be. And how large its
// letters are, of which so many are as high as the picture: pi asks as it starts, but they change with the size of the
// text and with the display, and in a pane that no window has shown yet they are a guess.
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { type Component, getCapabilities, getCellDimensions, setCapabilityOverrides } from "@earendil-works/pi-tui";
import { log } from "../../log.ts";
import { dataOf, type PiScreen } from "./pi-screen.ts";

/** Whether it takes a PNG, of one pixel here, by Kitty's protocol: a number that pi gives no picture, and the answer. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const QUESTION = `\x1b_Gi=2147483647,a=q,f=100;${PIXEL}\x1b\\`;
// biome-ignore lint/suspicious/noControlCharactersInRegex: an answer starts with Esc.
const ANSWER = /^\x1b_Gi=2147483647;(.*)\x1b\\$/s;
// biome-ignore lint/suspicious/noControlCharactersInRegex: an answer starts with Esc.
const LETTERS = /^\x1b\[6;(\d+);(\d+)t$/;
/** A window whose edge you drag changes many times a second. */
const SETTLED_MS = 150;
/** pi draws a picture as wide as it may be, by which an icon would fill the screen. */
const LARGEST = 2;
/** The columns beside a picture that pi leaves of the room it is given. */
const BESIDE = 2;

let isAsked = false;
let isRefused = false;

/** What Casterm shows, which pi does not know of. */
export const castermShows = () => ({ images: isRefused ? null : "kitty", trueColor: true, hyperlinks: true }) as const;

/** Asks the terminal about pictures as a session starts, and again as it changes; returns what stops that. */
export function askAboutPictures(
	{ ui, settingsManager }: Pick<PiScreen, "ui" | "settingsManager">,
	onTerminalInput: ExtensionUIContext["onTerminalInput"],
): () => void {
	const stopListening = onTerminalInput((data) => {
		const [, answer] = ANSWER.exec(data) ?? [];
		if (answer !== undefined) {
			if (answer !== "OK") {
				log("look", `the terminal shows no pictures: ${answer}`);
				isRefused = true;
				setCapabilityOverrides(settingsManager.getTerminalCapabilityOverrides());
				ui.invalidate();
				ui.requestRender();
			}
			return { consume: true };
		}
		const [, height, width] = LETTERS.exec(data) ?? [];
		const known = getCellDimensions();
		// pi draws the whole session anew for every answer, so one that says nothing new does not reach it.
		return Number(height) === known.heightPx && Number(width) === known.widthPx ? { consume: true } : undefined;
	});
	let settling: NodeJS.Timeout | undefined;
	const onResize = () => {
		clearTimeout(settling);
		// Another program that has the terminal meanwhile would take the answer for keys, and pi asks again after it.
		settling = setTimeout(() => ui.stopped || ui.queryCellSize(), SETTLED_MS);
	};
	// Node tells of a terminal's new size only where its columns or rows changed.
	process.on("SIGWINCH", onResize);
	if (process.env.TERM_PROGRAM === "casterm" && !process.env.TMUX && !isAsked) {
		isAsked = true;
		ui.terminal.write(QUESTION);
	}
	return () => {
		stopListening();
		process.off("SIGWINCH", onResize);
		clearTimeout(settling);
	};
}

/** The lines a picture takes, the first of which holds it; none where the terminal shows no pictures. */
export function pictureLines(picture: Component, room: number): readonly string[] {
	if (!getCapabilities().images) return [];
	const { widthPx } = dataOf.picture(picture).dimensions;
	const most = Math.ceil((LARGEST * widthPx) / getCellDimensions().widthPx);
	return picture.render(Math.min(room, most + BESIDE));
}
