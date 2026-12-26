package store

import (
	"context"
	"testing"
)

func TestFindReturnsNoOrder(t *testing.T) {
	orders := New(testDatabase(t))
	if _, err := orders.Find(context.Background(), "missing"); err != ErrNoOrder {
		t.Fatalf("got %v", err)
	}
}
