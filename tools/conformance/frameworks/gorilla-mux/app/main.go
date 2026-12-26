package main

import (
	"log"
	"net/http"
	"os"

	"github.com/gorilla/mux"
)

func routes(shop *orders) *mux.Router {
	r := mux.NewRouter()
	r.Use(timed)
	r.HandleFunc("/orders", shop.list).Methods("GET")
	r.HandleFunc("/orders", shop.create).Methods(http.MethodPost)
	r.HandleFunc("/orders/{id:[0-9]+}", shop.show).Methods("GET", "HEAD").Name("order")
	r.HandleFunc("/any", ok)
	r.Handle("/health", health{}).Methods("GET")
	r.Path("/chained").Methods("GET").HandlerFunc(created)
	r.Methods("PUT").Path("/methods-first").HandlerFunc(accepted)
	r.HandleFunc("/both", created).Methods("GET", "POST").Methods("POST")
	r.HandleFunc("/factory", respondsWith(http.StatusTeapot)).Methods("GET")

	r.HandleFunc("/header-twice", headerTwice).Methods("GET")
	r.HandleFunc("/redirect", redirect).Methods("GET")
	r.HandleFunc("/flushes", flushes).Methods("GET")
	r.HandleFunc("/nothing", nothing).Methods("GET")
	r.HandleFunc("/search", ok).Methods("GET").Queries("q", "{q}")

	split := r.NewRoute()
	split.Path("/split")
	split.Methods("DELETE")
	split.HandlerFunc(noContent)
	r.Path("/only-for-urls/{id}").BuildOnly()

	r.PathPrefix("/v1").Path("/items").Methods("GET").HandlerFunc(ok)
	api := r.PathPrefix("/api").Subrouter()
	api.Use(needsKey)
	api.HandleFunc("", ok).Methods("GET")
	api.HandleFunc("/users", ok).Methods("GET")
	admin := api.PathPrefix("/admin").Subrouter()
	admin.Use(needsRole("admin"))
	admin.HandleFunc("/orders/{id}", shop.show).Methods("GET")
	addHooks(r.PathPrefix("/hooks").Subrouter())
	return r
}

func addHooks(r *mux.Router) {
	r.HandleFunc("/paid", noContent).Methods("POST")
	r.Handle("/refunded", needsKey(http.HandlerFunc(accepted))).Methods("POST")
}

func main() {
	shop := &orders{byID: map[string]string{"1": "a lamp"}}
	http.Handle("/", routes(shop))
	log.Fatal(http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), nil))
}
