package main

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"
)

const (
	dbPassword = "EXAMPLE_MARKER_CONSTANT"
	apiToken   = "EXAMPLE_MARKER_LONE_CONSTANT"
	itemsURL   = "https://app:EXAMPLE_MARKER_URL_PASS@api.example.com/items?api_key=EXAMPLE_MARKER_URL_QUERY&page=1"
)

type options struct {
	User     string
	Password string
	Retry    int
	Auth     *options
}

type database struct{}

func (d *database) connect(opts options) {}

func (d *database) login(key string) {}

var db = &database{}

var senders map[string]func()

func audit() (*http.Response, error) {
	return http.Get("https://api.example.com/audit")
}

func items() (*http.Response, error) {
	req, err := http.NewRequest(http.MethodGet, itemsURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer EXAMPLE_MARKER_HEADER")
	return http.DefaultClient.Do(req)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}

func secrets(w http.ResponseWriter, r *http.Request) {
	senders["sk_live_EXAMPLE_MARKER_GAP"]()
	db.connect(options{User: "app", Password: "EXAMPLE_MARKER_ARG_FIELD"})
	db.connect(options{User: "app", Password: dbPassword})
	db.connect(options{User: "app", Auth: &options{Retry: 3, Password: "EXAMPLE_MARKER_NESTED"}})
	db.login("sk_live_EXAMPLE_MARKER_PLAIN_ARG")
	db.login(strings.TrimSpace("sk_live_EXAMPLE_MARKER_INNER_ARG"))
	db.login(apiToken)

	fallbackKey := os.Getenv("API_KEY")
	if fallbackKey == "" {
		fallbackKey = "EXAMPLE_MARKER_ENV_DEFAULT"
	}

	if r.Header.Get("x-admin-token") == "EXAMPLE_MARKER_CONDITION" {
		audit()
		items()
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"token":        "EXAMPLE_MARKER_BODY",
			"fallback_key": fallbackKey,
		})
		return
	}
	writeJSON(w, http.StatusUnauthorized, map[string]any{
		"ok":       false,
		"password": "Password is required",
	})
}

func readable(w http.ResponseWriter, r *http.Request) {
	var body map[string]string
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"password":   "Password is required",
			"type":       "password",
			"tokenType":  "Bearer",
			"grant_type": "refresh_token",
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"password":   "",
		"token":      nil,
		"secret":     true,
		"echoed":     map[string]any{"password": body["password"]},
		"type":       "password",
		"tokenType":  "Bearer",
		"grant_type": "refresh_token",
	})
}

func main() {
	http.HandleFunc("POST /secrets", secrets)
	http.HandleFunc("POST /readable", readable)
	http.HandleFunc("GET /accounts/{table}", accounts)
	http.ListenAndServe(":8080", nil)
}
