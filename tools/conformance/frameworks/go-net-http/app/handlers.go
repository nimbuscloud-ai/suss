package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
)

type order struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

func (o *orders) list(w http.ResponseWriter, r *http.Request) {
	all := []order{}
	for id, title := range o.byID {
		all = append(all, order{ID: id, Title: title})
	}
	writeJSON(w, http.StatusOK, all)
}

func (o *orders) show(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	title, found := o.byID[id]
	if !found {
		writeError(w, http.StatusNotFound, "no such order")
		return
	}
	writeJSON(w, http.StatusOK, order{ID: id, Title: title})
}

func (o *orders) create(w http.ResponseWriter, r *http.Request) {
	var in order
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "not JSON")
		return
	}
	if in.Title == "" {
		writeError(w, http.StatusUnprocessableEntity, "no title")
		return
	}
	writeJSON(w, http.StatusCreated, in)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func ok(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "ok") }

func noContent(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) }

func byMethod(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		fmt.Fprint(w, "list")
	case http.MethodPost:
		w.WriteHeader(http.StatusCreated)
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

func errorNoReturn(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("bad") != "" {
		http.Error(w, "bad", http.StatusBadRequest)
	}
	w.WriteHeader(http.StatusCreated)
}

func headerTwice(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusAccepted)
	w.WriteHeader(http.StatusInternalServerError)
}

func writeThenHeader(w http.ResponseWriter, r *http.Request) {
	w.Write([]byte("made"))
	w.WriteHeader(http.StatusCreated)
}

func errorThenHeader(w http.ResponseWriter, r *http.Request) {
	http.Error(w, "gone", http.StatusGone)
	w.WriteHeader(http.StatusOK)
}

func headerThenError(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusTeapot)
	http.Error(w, "late", http.StatusInternalServerError)
}

func informational(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusEarlyHints)
	w.WriteHeader(http.StatusCreated)
}

func nothing(w http.ResponseWriter, r *http.Request) {}

func headerOnly(w http.ResponseWriter, r *http.Request) { w.Header().Set("X-Shop", "1") }

func flushes(w http.ResponseWriter, r *http.Request) {
	w.(http.Flusher).Flush()
	w.WriteHeader(http.StatusCreated)
}

func redirect(w http.ResponseWriter, r *http.Request) {
	http.Redirect(w, r, "/orders", http.StatusSeeOther)
}

func notFound(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }

func deferred(w http.ResponseWriter, r *http.Request) {
	defer w.WriteHeader(http.StatusAccepted)
	w.Header().Set("X-Shop", "1")
}

func recovers(w http.ResponseWriter, r *http.Request) {
	defer func() {
		if recover() != nil {
			http.Error(w, "caught", http.StatusBadGateway)
		}
	}()
	panic("no")
}

func limited(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 4)
	if _, err := io.ReadAll(r.Body); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			http.Error(w, "too large", http.StatusRequestEntityTooLarge)
			return
		}
	}
	fmt.Fprint(w, "read")
}
