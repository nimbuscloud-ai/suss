package main

import (
	"log"
	"net/http"
)

type recorder struct {
	http.ResponseWriter
	status int
}

func (r *recorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func logged(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen := &recorder{ResponseWriter: w, status: 200}
		next.ServeHTTP(seen, r)
		log.Println(r.URL.Path, seen.status)
	})
}

type teapot struct{ http.ResponseWriter }

func (t teapot) WriteHeader(int) { t.ResponseWriter.WriteHeader(http.StatusTeapot) }

func brewed(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(teapot{w}, r)
	})
}

func needsKey(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Key") == "" {
			http.Error(w, "key", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func forgetsReturn(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Key") == "" {
			http.Error(w, "key", http.StatusUnauthorized)
		}
		next(w, r)
	}
}

func setsFirst(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusAccepted)
		next.ServeHTTP(w, r)
	})
}
