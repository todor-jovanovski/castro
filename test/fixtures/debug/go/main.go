// A Go app the debugger's tests attach to: it prices an order every 100 ms.
package main

import (
	"fmt"
	"time"
)

type Order struct {
	ID       int
	Customer string
	Lines    []float64
}

func main() {
	for id := 0; ; id++ {
		order := Order{ID: id, Customer: fmt.Sprintf("customer-%d", id), Lines: []float64{float64(id) * 1.5, 2}}
		fmt.Printf("order %d total %v\n", id, Total(order))
		time.Sleep(100 * time.Millisecond)
	}
}
