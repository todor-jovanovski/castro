# A Python app the debugger's tests attach to: it prices an order every 100 ms, and raises and catches an error for
# every fifth.
import time


def total(order):
    amount = sum(order["lines"])
    discount = 0.1 if order["id"] % 3 == 0 else 0
    return amount * (1 - discount)


def check(order):
    if order["id"] % 5 == 4:
        raise ValueError("order %d has no customer" % order["id"])


order_id = 0
while True:
    order = {"id": order_id, "customer": "customer-%d" % order_id, "lines": [order_id * 1.5, 2], "meta": {"tags": ["a"]}}
    try:
        check(order)
    except ValueError:
        pass  # Handled, as an app handles a bad request.
    print("order %d total %s" % (order_id, total(order)), flush=True)
    order_id += 1
    time.sleep(0.1)
