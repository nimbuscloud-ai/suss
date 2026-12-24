import { describe, expect, it } from "vitest";

import { type CaseFiles, checkFactContract } from "@suss/resolution";

import { goFixture } from "../__fixtures__/goProject.js";

const GO_MOD = "module example.com/app\n\ngo 1.22\n";

function goFile(...lines: string[]): string {
  return ["package app", "", ...lines, ""].join("\n");
}

/** Go's own spelling of each case the contract states. */
const SOURCES: Record<string, CaseFiles> = {
  "two functions, one parameter name": {
    "f.go": goFile(
      "func outer(loader int) {}",
      "",
      "func inner(loader int) {}",
    ),
  },
  "a name read inside a function": {
    "f.go": goFile("func handler(order int) int {", "\treturn order", "}"),
  },
  "a function calling its parameter": {
    "f.go": goFile("func guard(fn func(int)) {", "\tfn(1)", "}"),
  },
  "a name bound to a call": { "f.go": goFile("var registry = build()") },
  "a written-out sequence": {
    "f.go": goFile("var items = []string{first, second}"),
  },
  "a module exporting a name": { "f.go": goFile("func Build() {}") },
  "a class declaring a method": {
    "f.go": goFile("type Loader struct{}", "", "func (l *Loader) Load() {}"),
  },
  "a class constructed with an argument": {
    "f.go": goFile(
      "type Loader struct {",
      "\tsource string",
      "}",
      "",
      "var loader = Loader{source: source}",
    ),
  },
  "a name declared as a fallback": {
    "f.go": goFile("var client = cached || build()"),
  },
  "a property written through a name": {
    "f.go": goFile(
      "type ReportJob struct {",
      "\tRetries int",
      "}",
      "",
      "func setup() {",
      "\tjob := ReportJob{}",
      "\tjob.Retries = 3",
      "}",
    ),
  },
  "a class extending another": {
    "f.go": goFile(
      "type User struct{}",
      "",
      "func (u User) Save() {}",
      "",
      "type Admin struct {",
      "\tUser",
      "}",
    ),
  },
  "a value another file declares": {
    "source.go": goFile("var value = 1"),
    "f.go": goFile("var renamed = value"),
  },
  "a table of functions called by a key worked out at run time": {
    "f.go": goFile(
      'var TABLE = map[string]func(int){"created": onCreated, "deleted": onDeleted}',
      "",
      "func dispatch(kind string, payload int) {",
      "\tTABLE[kind](payload)",
      "}",
    ),
  },
  "a function written into a table under a computed key": {
    "f.go": goFile(
      "var REGISTRY = map[string]func(){}",
      "",
      "func register(name string, handler func()) {",
      "\tREGISTRY[name] = handler",
      "}",
    ),
  },
  "a list written with a spread": {
    "f.go": goFile("var items = append([]string{first}, rest...)"),
  },
  "an object written with a spread": {
    "f.go": goFile('var options = map[string]int{"a": first}'),
  },
  "a template string with a hole": {
    "f.go": [
      "package app",
      "",
      'import "fmt"',
      "",
      "var userID = lookup()",
      "",
      'var path = fmt.Sprintf("/users/%s/posts", userID)',
      "",
    ].join("\n"),
  },
  "a callback given each element of a list": {
    "f.go": goFile(
      "func first(users []string) string {",
      "\tfor _, user := range users {",
      "\t\treturn user",
      "\t}",
      '\treturn ""',
      "}",
    ),
  },
  "a callback given the parts of each element of a list": {
    "f.go": goFile(
      "func names(pairs map[string]string) string {",
      "\tfor name, kind := range pairs {",
      "\t\t_ = kind",
      "\t\treturn name",
      "\t}",
      '\treturn ""',
      "}",
    ),
  },
  "a callback given each position in a list": {
    "f.go": goFile(
      "func positions(users []string) int {",
      "\tfor at, user := range users {",
      "\t\t_ = user",
      "\t\treturn at",
      "\t}",
      "\treturn 0",
      "}",
    ),
  },
  "a call made on what another call returns": {
    "f.go": goFile("var query = build().where(first)"),
  },
  "a function comparing its two parameters": {
    "f.go": goFile(
      "func same(left, right int) bool {",
      "\treturn left == right",
      "}",
    ),
  },
  "arguments taken as a list and passed on": {
    "f.go": goFile(
      "func pull(first string, rest ...string) string {",
      "\tsend(first, rest...)",
      "\treturn rest[1]",
      "}",
    ),
  },
  "keyword arguments taken as a dictionary and passed on": {},
};

/** The cases Go's facts do not satisfy, each with why. */
const KNOWN_GAPS: Record<string, string> = {
  "a class constructed with an argument":
    "a Go struct has no constructor, so a literal sets fields by name and passes no argument",
  "a name declared as a fallback":
    "Go's || takes only booleans, so no Go expression picks the first value that is set",
  "a list written with a spread":
    "a Go literal cannot spread a slice, and append(xs, rest...) is a call",
  "an object written with a spread":
    "a Go map or struct literal cannot spread another",
  "a callback given the parts of each element of a list":
    "a range clause gives a key and an element, and Go cannot take an element apart into names",
  "a value another file declares":
    "every file of a package declares into one scope keyed on the folder, so a read reaches another file through the package's name and then its declaration, two rows rather than one",
  "arguments taken as a list and passed on":
    "the entries of a parameter written rest ...string are not yet stated as parameters",
  "keyword arguments taken as a dictionary and passed on":
    "Go has no keyword arguments",
};

describe("the Go adapter satisfies the fact contract", () => {
  it("keys every fact the way the rules expect", async () => {
    const failures = await checkFactContract(
      SOURCES,
      async (files) => {
        const fixture = await goFixture({ "go.mod": GO_MOD, ...files });
        fixture.remove();
        return fixture.db;
      },
      { known: KNOWN_GAPS },
    );
    expect(failures).toEqual([]);
  });
});
