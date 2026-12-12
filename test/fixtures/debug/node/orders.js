// A Node app the debugger's tests attach to: it prices an order every 100 ms, and throws and catches an error for
// every fifth.
function total(order) {
	const sum = order.lines.reduce((a, b) => a + b, 0);
	const discount = order.id % 3 === 0 ? 0.1 : 0;
	return sum * (1 - discount);
}

function check(order) {
	if (order.id % 5 === 4) throw new Error(`order ${order.id} has no customer`);
}

let id = 0;
setInterval(() => {
	const order = { id, customer: `customer-${id}`, lines: [id * 1.5, 2], meta: { tags: ["a", "b"] } };
	try {
		check(order);
	} catch {
		// Handled, as an app handles a bad request.
	}
	console.log(`order ${id} total ${total(order)}`);
	id++;
}, 100);
