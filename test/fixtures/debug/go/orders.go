package main

// Total is an order's lines, less a tenth for every third order.
func Total(order Order) float64 {
	amount := 0.0
	for _, line := range order.Lines {
		amount += line
	}
	discount := 0.0
	if order.ID%3 == 0 {
		discount = 0.1
	}
	return amount * (1 - discount)
}
