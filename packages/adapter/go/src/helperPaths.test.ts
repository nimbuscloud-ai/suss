/**
 * How a helper's paths become paths of the function that calls it: one
 * branch for each way a request can go, whatever else the caller calls.
 */

import { afterAll, describe, expect, it } from "vitest";

import { removePackProjects } from "./__fixtures__/packProject.js";
import { sentByHandlers } from "./__fixtures__/responseUnits.js";

afterAll(removePackProjects);

const HELPERS = `package app

import (
	"encoding/json"
	"net/http"
)

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func guard(w http.ResponseWriter, r *http.Request, code int) bool {
	if r.Host == "" {
		http.Error(w, "no host", code)
		return false
	}
	return true
}
`;

async function sentIn(handlers: string): Promise<Record<string, string[]>> {
  const source = `package app

import "net/http"
${handlers}`;
  return sentByHandlers(
    { "app/helpers.go": HELPERS, "app/app.go": source },
    "app/app.go",
  );
}

describe("a handler another function made", () => {
  it("is unread, since the wrapper can respond before the handler it is given", async () => {
    const found = await sentIn(`
func created(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) }

func auth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			w.WriteHeader(401)
			return
		}
		next(w, r)
	}
}

var guarded = auth(created)

type app struct{ create http.HandlerFunc }

func called(w http.ResponseWriter, r *http.Request) { auth(created)(w, r) }

func named(w http.ResponseWriter, r *http.Request) {
	h := auth(created)
	h(w, r)
}

func literal(w http.ResponseWriter, r *http.Request) {
	auth(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) })(w, r)
}

func ofPackage(w http.ResponseWriter, r *http.Request) { guarded(w, r) }

func ofField(w http.ResponseWriter, r *http.Request) {
	a := app{create: auth(created)}
	a.create(w, r)
}

func unwrapped(w http.ResponseWriter, r *http.Request) {
	h := created
	h(w, r)
}
`);

    expect(found).toMatchObject({
      called: ["unread auth(created)(w, r) (unread) when always"],
      named: ["unread h(w, r) (unread) when always"],
      literal: [expect.stringMatching(/^unread auth\(func/)],
      ofPackage: ["unread guarded(w, r) (unread) when always"],
      ofField: ["unread a.create(w, r) (unread) when always"],
      unwrapped: ["201 when always"],
    });
  });
});

describe("a switch whose cases call helpers", () => {
  it("has one branch for each case, and one more for each way a helper sends", async () => {
    const found = await sentIn(`
func always(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case "GET":
		writeJSON(w, 200, nil)
	case "POST":
		writeJSON(w, 201, nil)
	case "PUT":
		writeJSON(w, 202, nil)
	default:
		http.Error(w, "x", 405)
	}
}

func sometimes(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case "GET":
		if !guard(w, r, 400) {
			return
		}
		writeJSON(w, 200, nil)
	case "POST":
		if !guard(w, r, 401) {
			return
		}
		writeJSON(w, 201, nil)
	case "PUT":
		guard(w, r, 402)
	}
}

func byType(w http.ResponseWriter, r *http.Request) {
	switch r.Context().Value("thing").(type) {
	case string:
		writeJSON(w, 200, nil)
	case error:
		writeJSON(w, 500, nil)
	}
}
`);

    expect(found).toEqual({
      always: [
        '200 when r.Method == "GET"',
        '201 when r.Method == "POST"',
        '202 when r.Method == "PUT"',
        '405 when not r.Method == "GET", not r.Method == "POST", not r.Method == "PUT"',
      ],
      sometimes: [
        '400 when r.Method == "GET", r.Host == ""',
        '200 when r.Method == "GET", not !guard(w, r, 400), not r.Host == ""',
        '401 when r.Method == "POST", r.Host == ""',
        '201 when r.Method == "POST", not !guard(w, r, 401), not r.Host == ""',
        '402 when r.Method == "PUT", r.Host == ""',
      ],
      byType: [
        '200 when r.Context().Value("thing") is string',
        '500 when r.Context().Value("thing") is error',
      ],
    });
  });
});
