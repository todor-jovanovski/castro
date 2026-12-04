import { afterEach, describe, expect, it, vi } from "vitest";
import { Frames, Glide, pulse } from "./motion.ts";

afterEach(() => {
	vi.useRealTimers();
});

describe("Glide", () => {
	it("moves to a new value, quickly at first, and stays there", () => {
		const glide = new Glide(0, 400);
		expect(glide.set(1, 1000)).toBe(1400);
		expect(glide.value(1000)).toBe(0);
		expect(glide.value(1200)).toBeGreaterThan(0.5);
		expect(glide.value(1400)).toBe(1);
		expect(glide.set(1, 2000)).toBeUndefined();
	});

	it("turns back from where it is when the value changes midway", () => {
		const glide = new Glide(0, 400);
		glide.set(1, 0);
		const midway = glide.value(200);
		glide.set(0, 200);
		expect(glide.value(200)).toBe(midway);
		expect(glide.value(600)).toBe(0);
	});
});

describe("Frames", () => {
	it("runs frames only until what moves settles, and while something is held", () => {
		vi.useFakeTimers({ now: 0 });
		let frames = 0;
		const running = new Frames(() => frames++);
		running.until(100);
		vi.advanceTimersByTime(1000);
		expect(frames).toBeGreaterThan(1);
		expect(frames).toBeLessThan(6);
		const settled = frames;
		vi.advanceTimersByTime(1000);
		expect(frames).toBe(settled);
		running.hold("spinner", true);
		vi.advanceTimersByTime(800);
		expect(frames).toBeGreaterThan(settled + 5);
		running.hold("spinner", false);
		const stopped = frames;
		vi.advanceTimersByTime(1000);
		expect(frames).toBeLessThanOrEqual(stopped + 1);
		running.dispose();
	});
});

describe("pulse", () => {
	it("breathes between 0 and 1", () => {
		expect(pulse(0, 1000)).toBe(0);
		expect(pulse(500, 1000)).toBe(1);
	});
});
