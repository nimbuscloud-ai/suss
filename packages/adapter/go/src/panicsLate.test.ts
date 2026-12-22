/**
 * What a deferred function that recovers gets to send. Its status is
 * certain only when nothing in the handler can panic after a response,
 * since the client already has that one.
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

func recovered(w http.ResponseWriter) {
	if e := recover(); e != nil {
		http.Error(w, "x", 500)
	}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int) { http.Error(w, "no", code) }

func boom(w http.ResponseWriter) {
	w.WriteHeader(201)
	panic("no")
}

func save() error { return nil }
`;

/** What the recovering function sends in a handler with each body. */
async function recoveredIn(
  bodies: Readonly<Record<string, string>>,
): Promise<Record<string, string | undefined>> {
  const handlers = Object.entries(bodies).map(
    ([name, body]) =>
      `func ${name}(w http.ResponseWriter, r *http.Request) {\ndefer recovered(w)\n${body}\n}`,
  );
  const found = await sentByHandlers(
    {
      "app/helpers.go": HELPERS,
      "app/app.go": `package app\n\nimport "net/http"\n\n${handlers.join("\n\n")}`,
    },
    "app/app.go",
  );
  return Object.fromEntries(
    Object.entries(found).map(([name, sent]) => [
      name,
      sent.find((one) => one.endsWith("when e != nil")),
    ]),
  );
}

describe("a deferred function that recovers", () => {
  it("is in doubt when something can panic after a response", async () => {
    const found = await recoveredIn({
      afterWrite: `w.Write([]byte("x"))\nsave()`,
      afterError: `if r.Host == "" {\nhttp.Error(w, "no", 409)\n}\nsave()`,
      inHelper: "writeJSON(w, 201, r.Host)",
      helperPanics: "boom(w)",
      afterHelper: "fail(w, 409)\nsave()",
      usesResult: `_, err := w.Write([]byte("x"))\nif err != nil {\npanic(err)\n}`,
      inLoop: `for range r.Header {\nw.Write([]byte("x"))\n}`,
      returnsCall: `w.Write([]byte("x"))\nif save() != nil {\nreturn\n}`,
      readsPointer: `w.Write([]byte("x"))\nr.URL.Path = r.Host`,
    });

    const others = Object.entries(found).filter(
      ([, sent]) => sent !== "500 (in doubt) when e != nil",
    );
    expect(others).toEqual([]);
  });

  it("is certain when each response is the last thing its path does", async () => {
    const found = await recoveredIn({
      last: "save()\nw.WriteHeader(204)",
      returned: `if err := save(); err != nil {\nhttp.Error(w, "no", 409)\nreturn\n}\nw.WriteHeader(204)`,
      inBranches: "if save() != nil {\nfail(w, 409)\n} else {\nfail(w, 410)\n}",
      inCases: `switch r.Method {\ncase "GET":\nfail(w, 409)\nbreak\ndefault:\nw.WriteHeader(204)\n}`,
      nothing: "save()",
      harmless: "w.WriteHeader(204)\nsent := true\n_ = sent",
    });

    const others = Object.entries(found).filter(
      ([, sent]) => sent !== "500 when e != nil",
    );
    expect(others).toEqual([]);
  });
});
