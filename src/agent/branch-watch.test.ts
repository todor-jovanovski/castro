import { describe, expect, it } from "vitest";
import { type BranchSwitch, BranchWatch } from "./branch-watch.ts";

function watch(start: string) {
	let branch: string | undefined = start;
	const own: BranchSwitch[] = [];
	const elsewhere: BranchSwitch[] = [];
	const watcher = new BranchWatch(() => branch, {
		own: (change) => own.push(change),
		elsewhere: (change) => elsewhere.push(change),
	});
	return {
		watcher,
		own,
		elsewhere,
		switchTo: (to: string | undefined) => {
			branch = to;
		},
	};
}

describe("the branch watch", () => {
	it("takes a switch while the session's command runs for its own", () => {
		const { watcher, own, elsewhere, switchTo } = watch("main");
		watcher.started();
		switchTo("fix/a");
		watcher.check();
		watcher.ended();
		expect(own).toEqual([{ from: "main", to: "fix/a" }]);
		expect(elsewhere).toEqual([]);
		expect(watcher.branch).toBe("fix/a");
	});

	it("tells a switch between the session's commands as made elsewhere, once", () => {
		const { watcher, own, elsewhere, switchTo } = watch("fix/a");
		switchTo("fix/b");
		watcher.check();
		watcher.check();
		watcher.started();
		watcher.ended();
		expect(elsewhere).toEqual([{ from: "fix/a", to: "fix/b" }]);
		expect(own).toEqual([]);
	});

	it("notices a switch made elsewhere as the next command starts, before it counts its own", () => {
		const { watcher, own, elsewhere, switchTo } = watch("main");
		switchTo("other");
		watcher.started();
		switchTo("mine");
		watcher.ended();
		expect(elsewhere).toEqual([{ from: "main", to: "other" }]);
		expect(own).toEqual([{ from: "other", to: "mine" }]);
	});

	it("waits for every command running at once, and for a run that settles without their ends", () => {
		const { watcher, own, switchTo } = watch("main");
		watcher.started();
		watcher.started();
		switchTo("fix/a");
		watcher.ended();
		expect(own).toEqual([]);
		watcher.settle();
		expect(own).toEqual([{ from: "main", to: "fix/a" }]);
		watcher.ended();
		expect(own).toHaveLength(1);
	});
});
