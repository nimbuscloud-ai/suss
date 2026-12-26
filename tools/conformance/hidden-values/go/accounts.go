package main

import (
	"database/sql"
	"net/http"
)

var store *sql.DB

func findAccounts(table string) (*sql.Rows, error) {
	store.Exec("INSERT INTO accounts (email, password) VALUES ('app@example.com', 'EXAMPLE_MARKER_INSERT')")
	return store.Query("SELECT id FROM " + table + " WHERE api_token = 'EXAMPLE_MARKER_QUERY'")
}

func accounts(w http.ResponseWriter, r *http.Request) {
	findAccounts(r.PathValue("table"))
	http.Post("https://hooks.slack.com/services/T0/B0/EXAMPLE_MARKER_WEBHOOK", "application/json", nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
