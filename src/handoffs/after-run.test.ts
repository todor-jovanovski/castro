import { describe, expect, it } from "vitest";
import { type AfterRunQuestion, AfterRunQuestions } from "./after-run.ts";

/** A question that stays open until answered or set aside, recording where it was asked and what it holds. */
function question(asked: string[], held: string): AfterRunQuestion<string> & { answer: () => void } {
	let answer = () => {};
	return {
		answer: () => answer(),
		ask: (ctx, signal) => {
			asked.push(`${held} in ${ctx}`);
			return new Promise((resolve) => {
				answer = () => resolve(undefined);
				signal.addEventListener("abort", () => resolve(question(asked, `${held}, set aside`)));
			});
		},
	};
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("questions after a run", () => {
	it("wait until asked, and an answered one is done", async () => {
		const asked: string[] = [];
		const questions = new AfterRunQuestions<string>({ returned: () => {}, failed: () => {} });
		const finishing = question(asked, "finishing");
		questions.add(finishing);
		expect(asked).toEqual([]);
		expect(questions.waiting).toBe(1);
		questions.askWaiting("session 1");
		expect(asked).toEqual(["finishing in session 1"]);
		expect(questions.open).toBe(1);
		finishing.answer();
		await settle();
		expect(questions.open).toBe(0);
		expect(questions.waiting).toBe(0);
	});

	it("set aside, close and come back as they were, to be asked again in the continued session", async () => {
		const asked: string[] = [];
		let returned = 0;
		const questions = new AfterRunQuestions<string>({ returned: () => returned++, failed: () => {} });
		questions.add(question(asked, "finishing"));
		questions.askWaiting("session 1");
		questions.setAside();
		await settle();
		expect(questions.open).toBe(0);
		expect(questions.waiting).toBe(1);
		expect(returned).toBe(1);
		questions.askWaiting("session 2");
		expect(asked).toEqual(["finishing in session 1", "finishing, set aside in session 2"]);
	});

	it("tell of one that failed, which is not asked again", async () => {
		const errors: string[] = [];
		const questions = new AfterRunQuestions<string>({
			returned: () => {},
			failed: (error) => errors.push(error.message),
		});
		questions.add({ ask: async () => Promise.reject(new Error("the dialog broke")) });
		questions.askWaiting("session 1");
		await settle();
		expect(errors).toEqual(["the dialog broke"]);
		expect(questions.open).toBe(0);
		expect(questions.waiting).toBe(0);
	});

	it("are forgotten as the agent quits", () => {
		const questions = new AfterRunQuestions<string>({ returned: () => {}, failed: () => {} });
		questions.add(question([], "finishing"));
		questions.clear();
		expect(questions.waiting).toBe(0);
	});
});
