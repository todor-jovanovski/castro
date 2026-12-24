import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { breath, Motion } from "./motion.ts";

beforeEach(() => {
	vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
	vi.useRealTimers();
});

/** A motion by the fake clock, whose frames draw again what `draw` draws. */
function moving(draw: (motion: Motion) => void) {
	let frames = 0;
	const motion: Motion = new Motion(
		() => {
			frames++;
			draw(motion);
		},
		() => Date.now(),
	);
	return { motion, frames: () => frames };
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("Motion", () => {
	it("glides to a new value, quickly at first, and draws no frame once it is there", async () => {
		let to = 0;
		const seen: number[] = [];
		const { motion, frames } = moving((each) => seen.push(each.glide("bar", to, 400)));
		motion.glide("bar", to, 400);
		await run(500);
		expect(frames()).toBe(0);
		to = 1;
		seen.push(motion.glide("bar", to, 400));
		await run(200);
		expect(seen.at(-1)).toBeGreaterThan(0.5);
		await run(400);
		expect(seen.at(-1)).toBe(1);
		const settled = frames();
		await run(2000);
		expect(frames()).toBe(settled);
	});

	it("turns back from where it is when a value changes midway", async () => {
		const { motion } = moving(() => {});
		motion.glide("bar", 0, 400);
		motion.glide("bar", 1, 400);
		await run(200);
		const midway = motion.glide("bar", 1, 400);
		expect(motion.glide("bar", 0, 400)).toBe(midway);
		await run(500);
		expect(motion.glide("bar", 0, 400)).toBe(0);
	});

	it("tells how far a change has settled, and takes a new value as settled unless it is a change too", async () => {
		const { motion } = moving(() => {});
		expect(motion.settled("state", "idle", 100)).toBe(1);
		expect(motion.settled("row", true, 100, true)).toBe(0);
		expect(motion.settled("state", "working", 100)).toBe(0);
		await run(50);
		expect(motion.settled("state", "working", 100)).toBeCloseTo(0.5, 1);
		await run(100);
		expect(motion.settled("state", "working", 100)).toBe(1);
	});

	it("draws the frame that is due first, slower where nobody looks, and none where it is still", async () => {
		const { motion, frames } = moving(() => {});
		motion.wake(1000);
		motion.keep();
		await run(60);
		expect(frames()).toBe(1);
		motion.isSlow = true;
		motion.keep();
		await run(60);
		expect(frames()).toBe(1);
		await run(60);
		expect(frames()).toBe(2);
		motion.still = true;
		motion.glide("bar", 0);
		expect(motion.glide("bar", 1)).toBe(1);
		await run(1000);
		expect(frames()).toBe(2);
		motion.dispose();
		motion.keep();
		await run(1000);
		expect(frames()).toBe(2);
	});
});

describe("what goes on and on", () => {
	it("rests at its height half a minute after the last thing you did, and moves again as you come back", async () => {
		const seen: number[] = [];
		const { motion, frames } = moving((each) => seen.push(each.breath(2400)));
		motion.breath(2400);
		await run(29_000);
		expect(frames()).toBeGreaterThan(300);
		await run(4000);
		expect(seen.at(-1)).toBe(1);
		const rested = frames();
		await run(60_000);
		expect(frames()).toBe(rested);
		motion.touch();
		await run(1000);
		expect(frames()).toBeGreaterThan(rested + 5);
	});

	it("goes on while the agent works, and only counts on where nothing may move", async () => {
		const { motion, frames } = moving((each) => each.flow());
		motion.rests = false;
		motion.flow();
		await run(60_000);
		expect(motion.isResting).toBe(false);
		const before = frames();
		await run(1000);
		expect(frames() - before).toBeGreaterThan(15);
		motion.still = true;
		await run(100);
		const still = frames();
		await run(5000);
		expect(frames() - still).toBe(5);
		expect(motion.breath()).toBe(1);
	});
});

describe("breath", () => {
	it("is between 0 and 1", () => {
		expect(breath(0, 1000)).toBe(0);
		expect(breath(500, 1000)).toBe(1);
	});
});
