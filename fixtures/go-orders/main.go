// Command orders serves the order routes.
package main

import (
	"database/sql"
	"log"
	"net/http"
	"os"

	_ "github.com/jackc/pgx/v5/stdlib"

	"example.com/orders/billing"
	"example.com/orders/store"
)

func main() {
	db, err := sql.Open("pgx", os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal(err)
	}

	server := &Server{
		orders:  store.New(db),
		billing: &billing.Client{HTTP: http.DefaultClient},
	}
	log.Fatal(http.ListenAndServe(":8080", server.routes()))
}
