package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/gorilla/mux"
)

type order struct {
	Title string `json:"title"`
}

type orders struct{ byID map[string]string }

var errNoOrder = errors.New("no such order")

func (o *orders) find(id string) (string, error) {
	title, found := o.byID[id]
	if !found {
		return "", errNoOrder
	}
	return title, nil
}

func (o *orders) list(w http.ResponseWriter, r *http.Request) { _ = json.NewEncoder(w).Encode(o.byID) }

func (o *orders) show(w http.ResponseWriter, r *http.Request) {
	title, err := o.find(mux.Vars(r)["id"])
	if errors.Is(err, errNoOrder) {
		http.Error(w, "no such order", http.StatusNotFound)
		return
	}
	_ = json.NewEncoder(w).Encode(order{Title: title})
}

func (o *orders) create(w http.ResponseWriter, r *http.Request) {
	var in order
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		http.Error(w, "bad order", http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(in)
}

type health struct{}

func (health) ServeHTTP(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) }

func ok(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("ok")) }

func created(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusCreated) }

func accepted(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusAccepted) }

func noContent(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) }

func respondsWith(status int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) }
}

func headerTwice(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusCreated)
	w.WriteHeader(http.StatusInternalServerError)
}

func redirect(w http.ResponseWriter, r *http.Request) {
	http.Redirect(w, r, "/orders", http.StatusSeeOther)
}

func flushes(w http.ResponseWriter, r *http.Request) {
	w.(http.Flusher).Flush()
	w.WriteHeader(http.StatusAccepted)
}

func nothing(w http.ResponseWriter, r *http.Request) {}

func timed(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		_ = time.Since(start)
	})
}

func needsKey(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Key") == "" {
			http.Error(w, "no key", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func needsRole(role string) mux.MiddlewareFunc {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("X-Role") != role {
				http.Error(w, "wrong role", http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
