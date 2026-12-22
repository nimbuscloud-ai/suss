/** Helpers called from a function with more paths than suss lists, where a step may or may not have run before a response. */

import { afterEach, expect, it } from "vitest";

import { removePackProjects } from "../__fixtures__/packProject.js";
import { sentByHandlers } from "../__fixtures__/responseUnits.js";

afterEach(removePackProjects);

const TOO_MANY =
  "unmodeled control flow (path budget exceeded, more than 256 paths)";

const MANY_TESTS = Array.from(
  { length: 9 },
  (_, at) => `	if r.Header.Get("x${at}") != "" {
		note(w)
	}`,
).join("\n");

const HELPERS = `package app

import (
	"net/http"

	"example.com/web"
)

func note(w http.ResponseWriter) { w.Header().Set("a", "b") }

func cached(w http.ResponseWriter, tag string) bool {
	if tag == "a" {
		w.WriteHeader(304)
		return true
	}
	return false
}

func refuse(w http.ResponseWriter) { w.WriteHeader(403) }

func handOver(w http.ResponseWriter, tag string) {
	if tag == "a" {
		web.Finish(w)
	}
}
`;

const lastSentBy = async (steps: Readonly<Record<string, string>>) => {
  const handlers = Object.entries(steps).map(
    ([name, step]) => `
func ${name}(w http.ResponseWriter, r *http.Request) {
${MANY_TESTS}
	${step}
	w.WriteHeader(200)
}
`,
  );
  const found = await sentByHandlers(
    { "app/app.go": HELPERS + handlers.join("") },
    "app/app.go",
  );
  return Object.fromEntries(
    Object.entries(found).map(([name, all]) => [
      name,
      all.at(-1)?.replace(TOO_MANY, "too many"),
    ]),
  );
};

it("keeps the status past a helper that ends the path when it responds", async () => {
  const found = await lastSentBy({
    inBranch: `if r.Method == "GET" {
		if cached(w, r.Host) {
			return
		}
	}`,
    inBoth: `if r.Method == "GET" {
		cached(w, r.Host)
	} else {
		cached(w, r.URL.Path)
	}`,
    runsAfterwards: 'if r.Method == "GET" { defer cached(w, r.Host) }',
  });

  expect(found).toEqual({
    inBranch: "200 when too many",
    inBoth: "200 when too many",
    runsAfterwards: "200 when too many",
  });
});

it("doubts the status where a path past the helper may have a response already", async () => {
  const found = await lastSentBy({
    alwaysResponds: 'if r.Method == "GET" { refuse(w) }',
    handsOver: 'if r.Method == "GET" { handOver(w, r.Host) }',
    inLoop:
      "for _, tag := range r.TransferEncoding { if cached(w, tag) { return } }",
    beside: 'if r.Method == "GET" { go cached(w, r.Host) }',
  });

  expect(found).toEqual({
    alwaysResponds: "200 (in doubt) when too many",
    handsOver: "200 (in doubt) when too many",
    inLoop: "200 (in doubt) when too many",
    beside: "200 (in doubt) when too many",
  });
});
