/**
 * What a handler sends after a response fails, as `Encode` does on a value
 * it can't write. The status may not have been sent by then, and the code
 * that tests the error often sends another.
 */

import { afterEach, describe, expect, it } from "vitest";

import { removePackProjects } from "./__fixtures__/packProject.js";
import { sentByHandlers } from "./__fixtures__/responseUnits.js";

afterEach(removePackProjects);

const sentBy = (source: string) =>
  sentByHandlers(
    {
      "app/app.go": `package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"

	"example.com/audit"
)

type user struct{ Name string }

var one user
${source}`,
    },
    "app/app.go",
  );

const SENT_ONCE = ["200 when always"];
const SENT_OR_FAILED = [
  "200 when not err != nil",
  "500 (in doubt) when err != nil",
];

describe("a response whose error the handler tests", () => {
  it("is sent only where nothing else is sent for the error", async () => {
    const found = await sentBy(`
func inHeader(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode(one); err != nil {
		http.Error(w, "no", 500)
	}
}

func apart(w http.ResponseWriter, r *http.Request) {
	err := json.NewEncoder(w).Encode(one)
	if err != nil {
		w.WriteHeader(500)
		return
	}
	log.Println("sent")
}

func throughHelper(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode(one); err != nil {
		fail(w)
	}
}

func fail(w http.ResponseWriter) { http.Error(w, "no", 500) }

func afterwards(w http.ResponseWriter, r *http.Request) {
	err := json.NewEncoder(w).Encode(one)
	if err == nil {
		return
	}
	w.WriteHeader(500)
}

func panics(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode(one); err != nil {
		panic(err)
	}
}
`);

    expect(found).toEqual({
      inHeader: SENT_OR_FAILED,
      apart: SENT_OR_FAILED,
      throughHelper: ["500 (in doubt) when err != nil", SENT_OR_FAILED[0]],
      afterwards: ["200 when err == nil", "500 (in doubt) when not err == nil"],
      panics: ["200 when not err != nil", "throw none when err != nil"],
    });
  });

  it("is the only one where nothing is sent for the error", async () => {
    const found = await sentBy(`
func logged(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode(one); err != nil {
		log.Println(err)
	}
}

func dropped(w http.ResponseWriter, r *http.Request) {
	_ = json.NewEncoder(w).Encode(one)
}

func returnedFrom(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode(one); err != nil {
		log.Println(err)
		return
	}
	log.Println("sent")
}

func ignored(w http.ResponseWriter, r *http.Request) {
	_, _ = w.Write([]byte("ok"))
	http.Error(w, "no", 500)
}

func succeeded(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode(one); err == nil {
		http.Error(w, "too late", 500)
	}
}

func goesOn(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode(one); err != nil {
		log.Println(err)
	}
	http.Error(w, "too late", 500)
}
`);

    expect(found).toEqual({
      logged: SENT_ONCE,
      dropped: SENT_ONCE,
      returnedFrom: SENT_ONCE,
      ignored: SENT_ONCE,
      succeeded: SENT_ONCE,
      goesOn: SENT_ONCE,
    });
  });

  it("is sent only where nothing is deferred for the error", async () => {
    const found = await sentBy(`
func deferred(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode(one); err != nil {
		defer http.Error(w, "no", 500)
		return
	}
}
`);

    expect(found).toEqual({
      deferred: [
        "200 when not err != nil",
        "unread json.NewEncoder(w).Encode(one) (unread) when err != nil",
      ],
    });
  });

  it("is followed by the status that is picked for the error", async () => {
    const found = await sentBy(`
func picked(w http.ResponseWriter, r *http.Request) {
	code := 404
	if err := json.NewEncoder(w).Encode(one); err != nil {
		code = 500
	}
	http.Error(w, "no", code)
}
`);

    expect(found).toEqual({ picked: SENT_OR_FAILED });
  });

  it("is sent where a longer test of the error isn't met", async () => {
    const found = await sentBy(`
func onlyForPut(w http.ResponseWriter, r *http.Request) {
	err := json.NewEncoder(w).Encode(one)
	if err != nil && r.Method == "PUT" {
		http.Error(w, "no", 500)
		return
	}
	log.Println("sent")
}
`);

    expect(found).toEqual({
      onlyForPut: [
        '200 when not err != nil && r.Method == "PUT"',
        '500 (in doubt) when err != nil && r.Method == "PUT"',
      ],
    });
  });

  it("leaves the response unread on the paths that send nothing for the error, when others do", async () => {
    const found = await sentBy(`
func sometimes(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode(one); err != nil {
		if r.Method == "PUT" {
			http.Error(w, "no", 500)
			return
		}
		log.Println(err)
	}
}
`);

    expect(found).toEqual({
      sometimes: [
        "200 when not err != nil",
        '500 (in doubt) when err != nil, r.Method == "PUT"',
        'unread json.NewEncoder(w).Encode(one) (unread) when err != nil, not r.Method == "PUT"',
      ],
    });
  });

  it("has sent the status that was written before it", async () => {
    const found = await sentBy(`
func written(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(201)
	if err := json.NewEncoder(w).Encode(one); err != nil {
		http.Error(w, "no", 500)
	}
}
`);

    expect(found).toEqual({ written: ["201 when always"] });
  });
});

describe("a response whose error a helper returns", () => {
  it("is sent only where the caller sends nothing for the error", async () => {
    const found = await sentBy(`
func write(w http.ResponseWriter, value any) error {
	w.Header().Set("Content-Type", "application/json")
	return json.NewEncoder(w).Encode(value)
}

func writeTested(w http.ResponseWriter, value any) error {
	if err := json.NewEncoder(w).Encode(value); err != nil {
		return fmt.Errorf("encode: %w", err)
	}
	return nil
}

func writeNamed(w http.ResponseWriter, value any) (err error) {
	err = json.NewEncoder(w).Encode(value)
	return
}

func writeThrough(w http.ResponseWriter, value any) error {
	return errors.Join(write(w, value))
}

func direct(w http.ResponseWriter, r *http.Request) {
	if err := write(w, one); err != nil {
		http.Error(w, "no", 500)
	}
}

func tested(w http.ResponseWriter, r *http.Request) {
	if err := writeTested(w, one); err != nil {
		http.Error(w, "no", 500)
	}
}

func named(w http.ResponseWriter, r *http.Request) {
	if err := writeNamed(w, one); err != nil {
		http.Error(w, "no", 500)
	}
}

func through(w http.ResponseWriter, r *http.Request) {
	err := writeThrough(w, one)
	if err != nil {
		http.Error(w, "no", 500)
	}
}

func logged(w http.ResponseWriter, r *http.Request) {
	if err := write(w, one); err != nil {
		log.Println(err)
	}
}

func dropped(w http.ResponseWriter, r *http.Request) { write(w, one) }

func watched(w http.ResponseWriter, r *http.Request) {
	if err := write(w, one); err != nil {
		audit.Watch(w)
	}
}
`);

    expect(found).toEqual({
      direct: SENT_OR_FAILED,
      tested: [
        "200 when not err != nil",
        // The second test is the helper's own.
        "500 (in doubt) when err != nil, err != nil",
      ],
      named: SENT_OR_FAILED,
      through: SENT_OR_FAILED,
      logged: SENT_ONCE,
      dropped: SENT_ONCE,
      watched: [
        "200 when not err != nil",
        "unread write(w, one) (unread) when err != nil",
      ],
    });
  });

  it("keeps the other responses the helper sends as they are", async () => {
    const found = await sentBy(`
func write(w http.ResponseWriter, value *user) error {
	if value == nil {
		return errors.New("no user")
	}
	if value.Name == "" {
		w.WriteHeader(422)
		return errors.New("no name")
	}
	return json.NewEncoder(w).Encode(value)
}

func show(w http.ResponseWriter, r *http.Request) {
	if err := write(w, find(r)); err != nil {
		http.Error(w, "no", 500)
	}
}
`);

    expect(found).toEqual({
      show: [
        '200 when not value == nil, not value.Name == "", not err != nil',
        '422 when not value == nil, value.Name == ""',
        '500 (in doubt) when err != nil, value == nil || !(value.Name == "")',
      ],
    });
  });
});
