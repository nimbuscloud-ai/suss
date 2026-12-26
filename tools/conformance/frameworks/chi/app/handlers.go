package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/render"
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

func (o *orders) list(w http.ResponseWriter, r *http.Request) { writeJSON(w, http.StatusOK, o.byID) }

func (o *orders) show(w http.ResponseWriter, r *http.Request) {
	title, err := o.find(chi.URLParam(r, "id"))
	if errors.Is(err, errNoOrder) {
		http.Error(w, "no such order", http.StatusNotFound)
		return
	}
	writeJSON(w, http.StatusOK, order{Title: title})
}

func (o *orders) create(w http.ResponseWriter, r *http.Request) {
	var in order
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusCreated, in)
}

func (o *orders) createRendered(w http.ResponseWriter, r *http.Request) {
	var in order
	if err := render.DecodeJSON(r.Body, &in); err != nil {
		render.Status(r, http.StatusUnprocessableEntity)
		render.JSON(w, r, map[string]string{"error": err.Error()})
		return
	}
	render.Status(r, http.StatusCreated)
	render.JSON(w, r, in)
}

func (o *orders) remove(w http.ResponseWriter, r *http.Request) { render.NoContent(w, r) }

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

type health struct{}

func (health) ServeHTTP(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) }

func ok(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("ok")) }

func created(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusCreated) }

func accepted(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusAccepted) }

func respondsWith(status int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) }
}

func headerTwice(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusCreated)
	w.WriteHeader(http.StatusInternalServerError)
}

// The headers are sent already, so the status that render keeps is not.
func statusTooLate(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusAccepted)
	render.Status(r, http.StatusConflict)
	render.JSON(w, r, order{Title: "a lamp"})
}

func plainText(w http.ResponseWriter, r *http.Request) { render.PlainText(w, r, "ok") }

func noContent(w http.ResponseWriter, r *http.Request) { render.NoContent(w, r) }

func redirect(w http.ResponseWriter, r *http.Request) {
	http.Redirect(w, r, "/orders", http.StatusSeeOther)
}

func flushes(w http.ResponseWriter, r *http.Request) {
	if flusher, can := w.(http.Flusher); can {
		flusher.Flush()
	}
	w.WriteHeader(http.StatusAccepted)
}

func nothing(w http.ResponseWriter, r *http.Request) {}

type pageKey struct{}

func paginated(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := context.WithValue(r.Context(), pageKey{}, r.URL.Query().Get("page"))
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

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

func needsRole(role string) func(http.Handler) http.Handler {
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
