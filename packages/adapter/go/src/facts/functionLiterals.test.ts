import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import { nodeKey } from "./names.js";

import type { GoFixture } from "../__fixtures__/goProject.js";

const GO_MOD = "module example.com/app\n\ngo 1.22\n";

const TYPES = `package types

type Handler func()

func Run(fn func()) any { return nil }
`;

let fixture: GoFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

/** Whether the one literal in a function's body is stated to run as part of that function. */
async function runsThere(fn: string): Promise<boolean> {
  fixture = await goFixture({
    "go.mod": GO_MOD,
    "types/types.go": TYPES,
    "web/web.go": `package web

import (
	"net/http"

	"example.com/app/types"
	"example.com/lib"
)

type Local func()

type Generic[T any] func(T)

type job struct{ run func() }

var jobs []func()

func each[T any](fn func(T)) any { return nil }

${fn}
`,
  });
  const literal = fixture
    .node("web/web.go", fn.slice(0, fn.indexOf("(")), "function_declaration")
    .descendantsOfType("func_literal")[0];
  if (literal === undefined || literal === null) {
    throw new Error(`no literal in ${fn}`);
  }
  return fixture.db.has("inlineFn", [
    nodeKey(fixture.path("web/web.go"), literal),
  ]);
}

describe("a function literal", () => {
  it.each([
    "func Called() { func() {}() }",
    "func Deferred() { defer func() {}() }",
    "func CalledInParens() { (func() {})() }",
    "func Passed() error { return lib.Retry(func() {}) }",
    "func PassedInTheRun() any { return types.Run(func() {}) }",
    "func PassedToGeneric() any { return each[int](func(int) {}) }",
    'func PassedConverted(m *http.ServeMux) { m.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})) }',
    "func PassedConvertedGeneric() { lib.Use(Generic[int](func(int) {})) }",
  ])("runs as part of the function in %s", async (fn) => {
    expect(await runsThere(fn)).toBe(true);
  });

  it.each([
    "func Named() { work := func() {}; work() }",
    "func Returned() func() { return func() {} }",
    "func ReturnedInParens() any { return (func() {}) }",
    "func Listed() { jobs = append(jobs, func() {}) }",
    "func InField() job { return job{run: func() {}} }",
    "func Converted() any { return Local(func() {}) }",
    "func ConvertedInAnotherPackage() any { return types.Handler(func() {}) }",
    "func ConvertedOutside() lib.Handler { return lib.Handler(func() {}) }",
    "func ConvertedInTheLibrary() http.Handler { return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}) }",
    "func ConvertedGeneric() any { return Generic[int](func(int) {}) }",
    "func ConvertedToLocal() any { type local func(); return local(func() {}) }",
  ])("is a function of its own in %s", async (fn) => {
    expect(await runsThere(fn)).toBe(false);
  });
});
