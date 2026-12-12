// Tests of an order's total in TypeScript, run under the debugger with Vitest, its globals on (test/nvim/debug.test.ts).
interface Order {
	id: number;
	lines: number[];
}

function total(order: Order): number {
	const sum = order.lines.reduce((a, b) => a + b, 0);
	return sum;
}

test("total adds the lines", () => {
	const order: Order = { id: 7, lines: [3, 4] };
	expect(total(order)).toBe(7);
});
