package main

import (
	"log"
	"net/http"
	"os"

	"github.com/go-chi/chi/v5"
)

func routes(shop *orders) http.Handler {
	r := chi.NewRouter()
	r.Use(timed)
	r.Get("/orders", shop.list)
	r.Get("/orders/{id:[0-9]+}", shop.show)
	r.Post("/orders", shop.create)
	r.Post("/rendered", shop.createRendered)
	r.Delete("/orders/{id}", shop.remove)

	r.HandleFunc("/any", ok)
	r.Method("PUT", "/method", http.HandlerFunc(created))
	r.MethodFunc("PATCH", "/method", accepted)
	r.Get("/literal", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(203) })
	r.Get("/factory", respondsWith(http.StatusTeapot))
	r.Handle("/health", health{})

	r.Get("/header-twice", headerTwice)
	r.Get("/status-too-late", statusTooLate)
	r.Get("/plain-text", plainText)
	r.Get("/no-content", noContent)
	r.Get("/redirect", redirect)
	r.Get("/flushes", flushes)
	r.Get("/nothing", nothing)

	r.Route("/articles", func(r chi.Router) {
		r.Use(paginated)
		r.Get("/", ok)
		r.With(needsKey).Delete("/{slug}", noContent)
		r.Route("/{slug}/comments", func(r chi.Router) {
			r.Get("/", ok)
			r.With(needsKey, needsRole("editor")).Post("/", created)
		})
	})

	r.Group(func(r chi.Router) {
		r.Use(needsKey)
		r.Get("/account", ok)
		addSettings(r)
	})
	r.Get("/after-group", ok)

	r.Mount("/admin", adminRoutes(shop))
	return r
}

func addSettings(r chi.Router) {
	r.Put("/account/settings", accepted)
}

func adminRoutes(shop *orders) chi.Router {
	r := chi.NewRouter()
	r.Use(needsRole("admin"))
	r.Get("/", ok)
	r.Get("/orders/{id}", shop.show)
	return r
}

func main() {
	shop := &orders{byID: map[string]string{"1": "a lamp"}}
	log.Fatal(http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), routes(shop)))
}
