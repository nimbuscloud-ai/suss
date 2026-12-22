/** A status that a handler picks in a variable before it sends it, as `code := 500; if missing { code = 404 }` does. */

import { afterEach, describe, expect, it } from "vitest";

import { removePackProjects } from "./__fixtures__/packProject.js";
import { sentByHandlers } from "./__fixtures__/responseUnits.js";

afterEach(removePackProjects);

const sentBy = (source: string) =>
  sentByHandlers(
    {
      "app/app.go": `package app

import (
	"net/http"

	"example.com/audit"
)
${source}`,
    },
    "app/app.go",
  );

describe("a status a variable has", () => {
  it("is the one each path left in it", async () => {
    const found = await sentBy(`
func ifSet(w http.ResponseWriter, r *http.Request) {
	code := http.StatusInternalServerError
	if r.Method == "GET" {
		code = http.StatusNotFound
	}
	http.Error(w, "no", code)
}

func declared(w http.ResponseWriter, r *http.Request) {
	var code int
	if r.Method == "GET" {
		code = 200
	} else {
		code = 409
	}
	w.WriteHeader(code)
}

func inSwitch(w http.ResponseWriter, r *http.Request) {
	code, text := 500, "no"
	switch r.Method {
	case "PUT":
		code, text = 400, "bad"
	case "GET":
		code = 404
	}
	http.Error(w, text, code)
}

func orDefault(w http.ResponseWriter, r *http.Request) {
	code := audit.Status(r.Method)
	if code == 0 {
		code = 200
	}
	w.WriteHeader(code)
}
`);

    expect(found).toEqual({
      ifSet: ['404 when r.Method == "GET"', '500 when not r.Method == "GET"'],
      declared: [
        '200 when r.Method == "GET"',
        '409 when not r.Method == "GET"',
      ],
      inSwitch: [
        '400 when r.Method == "PUT"',
        '404 when r.Method == "GET"',
        '500 when not r.Method == "PUT", not r.Method == "GET"',
      ],
      orDefault: [
        "200 when code == 0",
        "unread audit.Status(r.Method) when not code == 0",
      ],
    });
  });

  it("is taken along to a helper that sends it", async () => {
    const found = await sentBy(`
func respond(w http.ResponseWriter, code int) {
	if code >= 500 {
		audit.Log("failed")
	}
	w.WriteHeader(code)
}

func throughHelper(w http.ResponseWriter, r *http.Request) {
	code := 201
	if r.Method == "PUT" {
		code = 503
	}
	respond(w, code)
}
`);

    expect(found).toEqual({
      throughHelper: [
        '503 when r.Method == "PUT"',
        '201 when not r.Method == "PUT"',
      ],
    });
  });

  it("isn't known where suss can't follow what writes it", async () => {
    const found = await sentBy(`
func pointedTo(w http.ResponseWriter, r *http.Request) {
	code := 500
	audit.Fill(&code)
	if r.Method == "GET" {
		code = 404
	}
	w.WriteHeader(code)
}

func inLiteral(w http.ResponseWriter, r *http.Request) {
	code := 500
	set := func() { code = 404 }
	if r.Method == "GET" {
		code = 409
		set()
	}
	w.WriteHeader(code)
}

func inLoop(w http.ResponseWriter, r *http.Request) {
	code := 200
	for range r.Header {
		code = 404
	}
	w.WriteHeader(code)
}

func counted(w http.ResponseWriter, r *http.Request) {
	code := 500
	if r.Method == "GET" {
		code += 3
	}
	w.WriteHeader(code)
}
`);

    expect(found).toEqual({
      pointedTo: ["unread code when always"],
      inLiteral: ["unread code when always"],
      inLoop: ["unread code when always"],
      counted: [
        'unread code when r.Method == "GET"',
        '500 when not r.Method == "GET"',
      ],
    });
  });

  it("is the one it had where a defer reads it", async () => {
    const found = await sentBy(`
func early(w http.ResponseWriter, r *http.Request) {
	code := 202
	defer w.WriteHeader(code)
	code = 500
	audit.Log("late")
}

func shadowed(w http.ResponseWriter, r *http.Request) {
	code := 500
	if r.Method == "GET" {
		code := 404
		audit.Log(code)
	}
	w.WriteHeader(code)
}
`);

    expect(found).toEqual({
      early: ["202 when always"],
      shadowed: ["500 when always"],
    });
  });
});
