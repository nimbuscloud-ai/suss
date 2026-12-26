package main

import (
	"encoding/json"
	"errors"
	"net/http"

	"example.com/orders/billing"
	"example.com/orders/store"
)

// Server has what the order routes need.
type Server struct {
	orders  store.Orders
	billing *billing.Client
}

func (s *Server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /orders/{id}", s.getOrder)
	mux.HandleFunc("POST /orders/{id}/charge", s.chargeOrder)
	return mux
}

func (s *Server) getOrder(w http.ResponseWriter, r *http.Request) {
	order, err := s.orders.Find(r.Context(), r.PathValue("id"))
	if errors.Is(err, store.ErrNoOrder) {
		http.Error(w, "no such order", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "could not read the order", http.StatusInternalServerError)
		return
	}
	json.NewEncoder(w).Encode(order)
}

func (s *Server) chargeOrder(w http.ResponseWriter, r *http.Request) {
	if err := s.billing.Charge(r.PathValue("id")); err != nil {
		http.Error(w, "could not charge the order", http.StatusBadGateway)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}
