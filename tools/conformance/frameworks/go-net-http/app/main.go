package main

import (
	"log"
	"net/http"
	"os"
	"time"
)

type orders struct{ byID map[string]string }

type health struct{}

func (health) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusNoContent)
}

func routes(o *orders) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /orders", o.list)
	mux.HandleFunc(http.MethodPost+" /orders", o.create)
	mux.HandleFunc("GET /orders/{id}", o.show)
	mux.HandleFunc("GET /exact/{$}", ok)
	mux.HandleFunc("/any", ok)
	mux.HandleFunc("/by-method", byMethod)
	mux.Handle("GET /health", health{})
	mux.Handle("GET /health-pointer", &health{})
	mux.HandleFunc("GET /literal", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(203) })

	mux.HandleFunc("GET /error-no-return", errorNoReturn)
	mux.HandleFunc("GET /header-twice", headerTwice)
	mux.HandleFunc("GET /write-then-header", writeThenHeader)
	mux.HandleFunc("GET /error-then-header", errorThenHeader)
	mux.HandleFunc("GET /header-then-error", headerThenError)
	mux.HandleFunc("GET /informational", informational)
	mux.HandleFunc("GET /nothing", nothing)
	mux.HandleFunc("GET /header-only", headerOnly)
	mux.HandleFunc("GET /flushes", flushes)
	mux.HandleFunc("GET /redirect", redirect)
	mux.HandleFunc("GET /not-found", notFound)
	mux.HandleFunc("GET /deferred", deferred)
	mux.HandleFunc("GET /recovers", recovers)
	mux.HandleFunc("POST /limited", limited)

	mux.Handle("GET /not-found-handler", http.NotFoundHandler())
	mux.Handle("GET /redirect-handler", http.RedirectHandler("/orders", http.StatusMovedPermanently))
	mux.Handle("GET /timeout", http.TimeoutHandler(http.HandlerFunc(noContent), time.Second, "late"))

	mux.Handle("GET /logged", logged(http.HandlerFunc(noContent)))
	mux.Handle("GET /keyed", needsKey(http.HandlerFunc(noContent)))
	mux.Handle("GET /logged-keyed", logged(needsKey(http.HandlerFunc(noContent))))
	mux.HandleFunc("GET /forgets-return", forgetsReturn(noContent))
	mux.Handle("GET /sets-first", setsFirst(http.HandlerFunc(redirect)))
	mux.Handle("GET /brewed", brewed(http.HandlerFunc(noContent)))

	inner := http.NewServeMux()
	inner.HandleFunc("GET /items", ok)
	inner.HandleFunc("GET /items/{id}", o.show)
	mux.Handle("/api/", http.StripPrefix("/api", inner))
	admin := http.NewServeMux()
	admin.HandleFunc("GET /admin/users", ok)
	mux.Handle("/admin/", needsKey(admin))
	return mux
}

func main() {
	shop := &orders{byID: map[string]string{"1": "a lamp"}}
	log.Fatal(http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), routes(shop)))
}
