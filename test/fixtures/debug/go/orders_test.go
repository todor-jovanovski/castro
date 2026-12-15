package main

import "testing"

func TestTotal(t *testing.T) {
	if got := Total(Order{ID: 1, Lines: []float64{3, 4}}); got != 7 {
		t.Fatalf("Total = %v, want 7", got)
	}
}
