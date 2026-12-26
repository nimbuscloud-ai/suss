// Package store reads orders from the database.
package store

import (
	"context"
	"database/sql"
	"errors"
)

// ErrNoOrder says there is no order with that id.
var ErrNoOrder = errors.New("no such order")

// Order is one row of the orders table.
type Order struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

// Orders finds orders.
type Orders interface {
	Find(ctx context.Context, id string) (*Order, error)
}

// Postgres finds orders in a Postgres database.
type Postgres struct {
	db *sql.DB
}

// New finds orders through db.
func New(db *sql.DB) *Postgres {
	return &Postgres{db: db}
}

// Find reads one order, and returns ErrNoOrder when there is none.
func (p *Postgres) Find(ctx context.Context, id string) (*Order, error) {
	var order Order
	row := p.db.QueryRowContext(ctx, "SELECT id, status FROM orders WHERE id = $1", id)
	err := row.Scan(&order.ID, &order.Status)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNoOrder
	}
	if err != nil {
		return nil, err
	}
	return &order, nil
}
