// Tests of an order's total, run under the debugger with node --test (test/nvim/debug.test.ts).
const { test } = require("node:test");
const assert = require("node:assert");

function total(lines) {
	const sum = lines.reduce((a, b) => a + b, 0);
	return sum;
}

test("total adds the lines", () => {
	const lines = [3, 4];
	const result = total(lines);
	assert.strictEqual(result, 7);
});
