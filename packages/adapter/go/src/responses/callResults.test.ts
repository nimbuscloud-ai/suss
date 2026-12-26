/**
 * Helpers whose result tells the caller which of their paths ran. No
 * handler here sends a 200 itself, so one is a path that ends without
 * sending anything.
 */

import { afterEach, describe, expect, it } from "vitest";

import { removePackProjects } from "../__fixtures__/packProject.js";
import {
  NET_HTTP_TO_THE_END,
  sentByHandlers,
} from "../__fixtures__/responseUnits.js";

afterEach(removePackProjects);

const HELPERS = `package app

import (
	"errors"
	"fmt"
	"net/http"
)

type user struct{ name string }

type problem struct{}

func (p *problem) Error() string { return "" }

func ok(w http.ResponseWriter, r *http.Request) bool {
	if r.Host == "" {
		http.Error(w, "no", 400)
		return false
	}
	return true
}

func refused(w http.ResponseWriter, r *http.Request) bool {
	return !ok(w, r)
}

func passedOn(w http.ResponseWriter, r *http.Request) bool {
	return ok(w, r)
}

func check(w http.ResponseWriter, r *http.Request) error {
	if r.Host == "" {
		http.Error(w, "no", 400)
		return errors.New("no host")
	}
	return nil
}

func checked(w http.ResponseWriter, r *http.Request) error {
	if err := lookUp(r); err != nil {
		http.Error(w, "no", 400)
		return err
	}
	return nil
}

func wrapped(w http.ResponseWriter, r *http.Request) error {
	if err := lookUp(r); err != nil {
		http.Error(w, "no", 400)
		return fmt.Errorf("look up: %w", err)
	}
	return nil
}

func auth(w http.ResponseWriter, r *http.Request) (user, bool) {
	if r.Host == "" {
		http.Error(w, "no", 401)
		return user{}, false
	}
	return user{name: "a"}, true
}

func load(w http.ResponseWriter, r *http.Request) *user {
	if r.Host == "" {
		http.Error(w, "no", 404)
		return nil
	}
	return &user{}
}

func bare(w http.ResponseWriter, r *http.Request) (allowed bool, err error) {
	if r.Host == "" {
		http.Error(w, "no", 403)
		err = errors.New("no host")
		return
	}
	allowed = true
	return
}

func silent(w http.ResponseWriter, r *http.Request) bool {
	if r.Host == "" {
		http.Error(w, "no", 400)
		return false
	}
	return r.Method != "GET"
}

func recovers(w http.ResponseWriter, r *http.Request) bool {
	defer func() { recover() }()
	if r.Host == "" {
		http.Error(w, "no", 400)
		return false
	}
	return true
}

func changedLater(w http.ResponseWriter, r *http.Request) (allowed bool) {
	defer func() { allowed = r.Method == "GET" }()
	if r.Host == "" {
		http.Error(w, "no", 400)
		return false
	}
	return true
}

func overwritten(w http.ResponseWriter, r *http.Request) (err error) {
	if r.Host == "" {
		http.Error(w, "no", 400)
		err = errors.New("no host")
	}
	if r.Method == "GET" {
		err = errors.New("no")
	}
	return
}

func typed(w http.ResponseWriter, r *http.Request) *problem {
	if r.Host == "" {
		http.Error(w, "no", 400)
		return &problem{}
	}
	return nil
}

func typedPassedOn(w http.ResponseWriter, r *http.Request) error {
	return typed(w, r)
}
`;

/** What each handler sends, where each one is the body of a function that takes `w` and `r`. */
async function sentBy(
  bodies: Readonly<Record<string, string>>,
): Promise<Record<string, string[]>> {
  const handlers = Object.entries(bodies).map(
    ([name, body]) =>
      `func ${name}(w http.ResponseWriter, r *http.Request) {\n${body}\n}`,
  );
  const all = await sentByHandlers(
    { "app/app.go": [HELPERS, ...handlers].join("\n\n") },
    "app/app.go",
    NET_HTTP_TO_THE_END,
  );
  return Object.fromEntries(
    Object.keys(bodies).map((name) => [
      name,
      [
        ...new Set(
          (all[name] ?? []).map((one) => one.split(" when ")[0] ?? ""),
        ),
      ].sort(),
    ]),
  );
}

const DONE = 'http.Error(w, "done", 418)';

describe("a caller that tests what a helper gave back", () => {
  it("has no path past a helper that responded, for a bool", async () => {
    const found = await sentBy({
      not: `if !ok(w, r) { return }\n${DONE}`,
      whenFine: `if ok(w, r) {\n${DONE}\n}`,
      named: `fine := ok(w, r)\nif !fine { return }\n${DONE}`,
      declared: `var fine = ok(w, r)\nif !fine { return }\n${DONE}`,
      isFalse: `if ok(w, r) == false { return }\n${DONE}`,
      isntTrue: `if true != (ok(w, r)) { return }\n${DONE}`,
      either: `if !ok(w, r) || r.Method == "" { http.Error(w, "no", 405); return }\n${DONE}`,
      tagged: `switch ok(w, r) {\ncase false:\n\treturn\n}\n${DONE}`,
      other: `switch ok(w, r) {\ncase true:\n${DONE}\ndefault:\n}`,
      opposite: `if refused(w, r) { return }\n${DONE}`,
      handedOn: `if !passedOn(w, r) { return }\n${DONE}`,
      inLoop: `for {\nif !ok(w, r) { return }\n${DONE}\nreturn\n}`,
    });

    expect(found).toEqual({
      not: ["400", "418"],
      whenFine: ["400", "418"],
      named: ["400", "418"],
      declared: ["400", "418"],
      isFalse: ["400", "418"],
      isntTrue: ["400", "418"],
      either: ["400", "405", "418"],
      tagged: ["400", "418"],
      other: ["400", "418"],
      opposite: ["400", "418"],
      handedOn: ["400", "418"],
      inLoop: ["400", "418"],
    });
  });

  it("keeps what an earlier round of a loop sent, when the last round is the one tested", async () => {
    const found = await sentBy({
      until: `for load(w, r) == nil {\n}\n${DONE}`,
      whileFine: `for ok(w, r) {\n}\n${DONE}`,
      whileRefused: `for !ok(w, r) {\n}\n${DONE}`,
      inside: `for {\nif ok(w, r) { break }\n}\n${DONE}`,
    });

    expect(found).toEqual({
      until: ["404", "418 (in doubt)"],
      whileFine: ["400", "418 (in doubt)"],
      whileRefused: ["400", "418 (in doubt)"],
      inside: ["400 (in doubt)", "418 (in doubt)"],
    });
  });

  it("has none for an error, one of several results, a pointer or a named result", async () => {
    const found = await sentBy({
      made: `if err := check(w, r); err != nil { return }\n${DONE}`,
      tested: `if err := checked(w, r); err != nil { return }\n${DONE}`,
      formatted: `err := wrapped(w, r)\nif nil != err { return }\n${DONE}`,
      second: `u, fine := auth(w, r)\nif !fine { return }\nlog(u)\n${DONE}`,
      pointer: `u := load(w, r)\nif u == nil { return }\n${DONE}`,
      typedPointer: `var u *user\nu = load(w, r)\nif u == nil { return }\n${DONE}`,
      bareBool: `allowed, _ := bare(w, r)\nif !allowed { return }\n${DONE}`,
      bareError: `_, err := bare(w, r)\nif err != nil { return }\n${DONE}`,
      again: `err := check(w, r)\nif err != nil { return }\nif err = checked(w, r); err != nil { return }\n${DONE}`,
      alreadyDeclared: `var err error\nerr = check(w, r)\nif err != nil { return }\n${DONE}`,
    });

    expect(found).toEqual({
      made: ["400", "418"],
      tested: ["400", "418"],
      formatted: ["400", "418"],
      second: ["401", "418"],
      pointer: ["404", "418"],
      typedPointer: ["404", "418"],
      bareBool: ["403", "418"],
      bareError: ["403", "418"],
      again: ["400", "418"],
      alreadyDeclared: ["400", "418"],
    });
  });

  it("keeps a path that can run, where the helper's result isn't certain", async () => {
    const found = await sentBy({
      unsaid: `if !silent(w, r) { return }\n${DONE}`,
      afterPanic: `if !recovers(w, r) { return }\n${DONE}`,
      deferred: `if !changedLater(w, r) { return }\n${DONE}`,
      nilPointer: `if err := typedPassedOn(w, r); err != nil { return }\n${DONE}`,
      nilInError: `var err error = typed(w, r)\nif err != nil { return }\n${DONE}`,
      nilAssigned: `var err error\nerr = typed(w, r)\nif err != nil { return }\n${DONE}`,
      overwrites: `if err := overwritten(w, r); err != nil { return }\n${DONE}`,
    });

    for (const [name, statuses] of Object.entries(found)) {
      expect([name, statuses]).toEqual([name, expect.arrayContaining(["200"])]);
    }
  });

  it("keeps a path that can run, where the test may read something else", async () => {
    const found = await sentBy({
      byPointer: `fine := ok(w, r)\nflip(&fine)\nif !fine { return }\n${DONE}`,
      inLiteral: `fine := ok(w, r)\nfunc() { fine = r.Method == "GET" }()\nif !fine { return }\n${DONE}`,
      rewritten: `fine := ok(w, r)\nfine = r.Method == "GET"\nif !fine { return }\n${DONE}`,
      inBranch: `fine := ok(w, r)\nif r.Method == "GET" { fine = false }\nif !fine { return }\n${DONE}`,
      worked: `fine := ok(w, r)\nfine = fine && r.Method == "GET"\nif !fine { return }\n${DONE}`,
      fromLoop: `fine := ok(w, r)\nfor i := 0; i < 2; i++ {\nif !fine { return }\nfine = r.Method == "GET"\n}\n${DONE}`,
      eitherWay: `if !ok(w, r) || r.Method == "" { return }\n${DONE}`,
      otherCall: `ok(w, r)\nif !allowed(r) { return }\n${DONE}`,
      oneOfCases: `switch ok(w, r) {\ncase true, r.Method == "":\n\treturn\n}\n${DONE}`,
      fellInto: `fine := ok(w, r)\nswitch {\ncase r.Method == "":\n\tfine = false\n\tfallthrough\ncase r.Method == "GET":\n\tif !fine { return }\n}\n${DONE}`,
      jumpedOver: `fine := ok(w, r)\nif r.Method == "" { goto test }\nfine = true\ntest:\nif fine { return }\n${DONE}`,
      shadowed: `fine := ok(w, r)\nif fine := r.Method == "GET"; !fine { return }\nlog(fine)\n${DONE}`,
    });

    for (const [name, statuses] of Object.entries(found)) {
      expect([name, statuses]).toEqual([name, expect.arrayContaining(["200"])]);
    }
  });
});
