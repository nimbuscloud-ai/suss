import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import { bindGoEvaluator } from "../values/evaluator.js";
import { bodyReadingIn, goBodyPaths } from "./bodyPaths.js";
import { operandsOf, predicateOf } from "./predicates.js";

import type { GoFixture } from "../__fixtures__/goProject.js";
import type { GoNode } from "../parser.js";

const GO_MOD = "module example.com/app\n\ngo 1.22\n";

const CHECKS = `package app

import (
	"errors"
	"net/http"
)

type reply struct {
	StatusCode int
	Body       []byte
}

const retries = 3

func check(resp *reply, err error, ok bool, n int, items map[string]bool) error {
	if err != nil {
		return err
	}
	if nil == resp {
		return errors.New("no reply")
	}
	if resp.StatusCode == http.StatusNotFound {
		return errors.New("missing")
	}
	if resp.StatusCode >= 500 && resp.StatusCode < 600 && n <= retries {
		return errors.New("retry")
	}
	if !(n > 1) || ok || items["x"] {
		return nil
	}
	if (resp.StatusCode) != 200 {
		return nil
	}
	if len(resp.Body) == 0 {
		return nil
	}
	if kind := "admin"; kind == "admin" {
		return nil
	}
	if n+1 > 0 {
		return nil
	}
	switch resp.StatusCode {
	case http.StatusOK, 201:
		return nil
	}
	switch {
	case n < 0, ok:
		return nil
	}
	switch err {
	case nil:
		return nil
	}
	var v any = resp
	switch v.(type) {
	case *reply, string:
		return nil
	}
	for i := 0; i < n; i++ {
	}
	return nil
}

func waits(done chan bool, v any, ready func() bool) {
	if <-done {
		return
	}
	switch v.(type) {
	case nil:
		return
	}
	if ready() {
		return
	}
	for ;; {
		break
	}
}
`;

let fixture: GoFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

async function project(source: string): Promise<GoFixture> {
  fixture = await goFixture({ "go.mod": GO_MOD, "app/app.go": source });
  bindGoEvaluator(fixture.db, {
    files: fixture.read.files,
    facts: fixture.facts,
  });
  return fixture;
}

function readAt(at: GoFixture, text: string, type: string, nth = 0) {
  return predicateOf(at.node("app/app.go", text, type, nth), at.db);
}

describe("a Go condition as a predicate", () => {
  it("reads a comparison with nil, on either side, as a null check", async () => {
    const at = await project(CHECKS);

    expect(readAt(at, "err != nil", "binary_expression")).toEqual({
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "err" },
      negated: true,
    });
    expect(readAt(at, "nil == resp", "binary_expression")).toEqual({
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "resp" },
      negated: false,
    });
  });

  it("reads a field off a name as the name and the fields, and a status constant as its number", async () => {
    const at = await project(CHECKS);

    expect(
      readAt(at, "resp.StatusCode == http.StatusNotFound", "binary_expression"),
    ).toEqual({
      type: "comparison",
      left: { type: "dependency", name: "resp", accessChain: ["StatusCode"] },
      op: "eq",
      right: { type: "literal", value: 404 },
    });
  });

  it("reads a chain of && as one conjunction, each comparison with its operator, and a package constant as its value", async () => {
    const at = await project(CHECKS);
    const status = {
      type: "dependency",
      name: "resp",
      accessChain: ["StatusCode"],
    };

    expect(
      readAt(
        at,
        "resp.StatusCode >= 500 && resp.StatusCode < 600 && n <= retries",
        "binary_expression",
      ),
    ).toEqual({
      type: "compound",
      op: "and",
      operands: [
        {
          type: "comparison",
          left: status,
          op: "gte",
          right: { type: "literal", value: 500 },
        },
        {
          type: "comparison",
          left: status,
          op: "lt",
          right: { type: "literal", value: 600 },
        },
        {
          type: "comparison",
          left: { type: "unresolved", sourceText: "n" },
          op: "lte",
          right: { type: "literal", value: 3 },
        },
      ],
    });
  });

  it("reads !, ||, parentheses, a bool on its own and an index as a test of its truth", async () => {
    const at = await project(CHECKS);

    expect(
      readAt(at, '!(n > 1) || ok || items["x"]', "binary_expression"),
    ).toEqual({
      type: "compound",
      op: "or",
      operands: [
        {
          type: "negation",
          operand: {
            type: "comparison",
            left: { type: "unresolved", sourceText: "n" },
            op: "gt",
            right: { type: "literal", value: 1 },
          },
        },
        {
          type: "truthinessCheck",
          subject: { type: "unresolved", sourceText: "ok" },
          negated: false,
        },
        {
          type: "truthinessCheck",
          subject: { type: "unresolved", sourceText: 'items["x"]' },
          negated: false,
        },
      ],
    });
    expect(readAt(at, "(resp.StatusCode) != 200", "binary_expression")).toEqual(
      {
        type: "comparison",
        left: {
          type: "dependency",
          name: "resp",
          accessChain: ["StatusCode"],
        },
        op: "neq",
        right: { type: "literal", value: 200 },
      },
    );
  });

  it("keeps a call it cannot read inside a comparison, and an operator it does not model, opaque", async () => {
    const at = await project(CHECKS);

    expect(readAt(at, "len(resp.Body) == 0", "binary_expression")).toEqual({
      type: "comparison",
      left: { type: "unresolved", sourceText: "len(resp.Body)" },
      op: "eq",
      right: { type: "literal", value: 0 },
    });
    expect(readAt(at, "i++", "inc_statement")).toEqual({
      type: "opaque",
      sourceText: "i++",
      reason: "complexExpression",
    });
    expect(readAt(at, "n+1", "binary_expression")).toEqual({
      type: "opaque",
      sourceText: "n+1",
      reason: "complexExpression",
    });
  });

  it("reads a string a local settles to as a literal", async () => {
    const at = await project(CHECKS);

    expect(readAt(at, 'kind == "admin"', "binary_expression")).toEqual({
      type: "comparison",
      left: { type: "literal", value: "admin" },
      op: "eq",
      right: { type: "literal", value: "admin" },
    });
  });

  it("reads a case of a switch on a value as the value equal to any of the case's expressions", async () => {
    const at = await project(CHECKS);

    expect(readAt(at, "case http.StatusOK", "expression_case")).toEqual({
      type: "compound",
      op: "or",
      operands: [
        {
          type: "comparison",
          left: {
            type: "dependency",
            name: "resp",
            accessChain: ["StatusCode"],
          },
          op: "eq",
          right: { type: "literal", value: 200 },
        },
        {
          type: "comparison",
          left: {
            type: "dependency",
            name: "resp",
            accessChain: ["StatusCode"],
          },
          op: "eq",
          right: { type: "literal", value: 201 },
        },
      ],
    });
    expect(readAt(at, "case nil", "expression_case")).toEqual({
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "err" },
      negated: false,
    });
  });

  it("reads a case of a switch with no value as any of its tests, and a case of a type switch as a test of the type", async () => {
    const at = await project(CHECKS);

    expect(readAt(at, "case n < 0", "expression_case")).toEqual({
      type: "compound",
      op: "or",
      operands: [
        {
          type: "comparison",
          left: { type: "unresolved", sourceText: "n" },
          op: "lt",
          right: { type: "literal", value: 0 },
        },
        {
          type: "truthinessCheck",
          subject: { type: "unresolved", sourceText: "ok" },
          negated: false,
        },
      ],
    });
    expect(readAt(at, "case *reply", "type_case")).toEqual({
      type: "compound",
      op: "or",
      operands: [
        {
          type: "typeCheck",
          subject: { type: "unresolved", sourceText: "v" },
          expectedType: "*reply",
        },
        {
          type: "typeCheck",
          subject: { type: "unresolved", sourceText: "v" },
          expectedType: "string",
        },
      ],
    });
  });

  it("reads a three-part loop by its condition", async () => {
    const at = await project(CHECKS);

    expect(readAt(at, "i := 0; i < n; i++", "for_clause")).toEqual({
      type: "comparison",
      left: { type: "unresolved", sourceText: "i" },
      op: "lt",
      right: { type: "unresolved", sourceText: "n" },
    });
  });

  it("keeps a receive, a call and a loop with no condition opaque, and reads `case nil` of a type switch as a null check", async () => {
    const at = await project(CHECKS);
    const opaque = (sourceText: string) => ({
      type: "opaque",
      sourceText,
      reason: "complexExpression",
    });

    expect(readAt(at, "<-done", "unary_expression")).toEqual(opaque("<-done"));
    expect(readAt(at, "ready()", "call_expression")).toEqual(opaque("ready()"));
    expect(readAt(at, ";;", "for_clause")).toEqual(opaque(";;"));
    expect(
      readAt(at, "case nil:\n\t\treturn\n\t}\n\tif ready", "type_case"),
    ).toEqual({
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "v" },
      negated: false,
    });
  });

  it("reads a call the inputs name as a test of its truth", async () => {
    const at = await project(CHECKS);
    const call = at.node("app/app.go", "ready()", "call_expression");

    expect(
      predicateOf(
        call,
        at.db,
        new Map([[call.id, { type: "input", inputRef: "ready", path: [] }]]),
      ),
    ).toEqual({
      type: "truthinessCheck",
      subject: { type: "input", inputRef: "ready", path: [] },
      negated: false,
    });
  });

  it("takes an operand's input from the inputs given, by node", async () => {
    const at = await project(CHECKS);
    const test = at.node("app/app.go", "n <= retries", "binary_expression");
    const n = test.childForFieldName("left") as GoNode;

    expect(
      predicateOf(
        test,
        at.db,
        new Map([[n.id, { type: "input", inputRef: "n", path: [] }]]),
      ),
    ).toEqual({
      type: "comparison",
      left: { type: "input", inputRef: "n", path: [] },
      op: "lte",
      right: { type: "literal", value: 3 },
    });
  });
});

describe("the operands of a Go condition", () => {
  it("lists the names, fields and indexes a condition tests, through !, && and ||", async () => {
    const at = await project(CHECKS);
    const operands = (text: string, type: string) =>
      operandsOf(at.node("app/app.go", text, type)).map((one) => one.text);

    expect(
      operands('!(n > 1) || ok || items["x"]', "binary_expression"),
    ).toEqual(["n", "ok", 'items["x"]']);
    expect(operands("len(resp.Body) == 0", "binary_expression")).toEqual([]);
    expect(operands("case http.StatusOK", "expression_case")).toEqual([
      "resp.StatusCode",
      "http.StatusOK",
    ]);
    expect(operands("case n < 0", "expression_case")).toEqual(["n", "ok"]);
    expect(operands("case *reply", "type_case")).toEqual(["v"]);
    expect(operands("i := 0; i < n; i++", "for_clause")).toEqual(["i", "n"]);
    expect(operands(";;", "for_clause")).toEqual([]);
    expect(operands("n+1", "binary_expression")).toEqual([]);
    expect(operands("<-done", "unary_expression")).toEqual([]);
    expect(operands("(resp.StatusCode) != 200", "binary_expression")).toEqual([
      "resp.StatusCode",
    ]);
    expect(operands("i++", "inc_statement")).toEqual([]);
  });
});

describe("the conditions a body's paths give a unit", () => {
  it("states each path's conditions with their predicates, for every exit and for the paths off the end", async () => {
    const at = await project(`package app

func get(code int, skip bool) string {
	if code == 404 {
		return "missing"
	}
	if skip {
		return ""
	}
	return "ok"
}

func touch(skip bool) {
	if skip {
		return
	}
}
`);
    const reading = bodyReadingIn(at, at.path("app/app.go"));
    if (reading === null) {
      throw new Error("app.go was not read");
    }
    const paths = goBodyPaths(
      at.node("app/app.go", "func get", "function_declaration"),
      reading,
    );
    const [missing] = paths.exits;

    expect(missing?.paths.map((path) => path.unitConditions)).toEqual([
      [
        {
          sourceText: "code == 404",
          structured: {
            type: "comparison",
            left: { type: "unresolved", sourceText: "code" },
            op: "eq",
            right: { type: "literal", value: 404 },
          },
          polarity: "positive",
          source: "explicit",
        },
      ],
    ]);
    expect(
      paths.exits[2]?.paths[0]?.unitConditions.map(
        (one) => `${one.polarity} ${one.structured?.type}`,
      ),
    ).toEqual(["negative comparison", "negative truthinessCheck"]);

    const touched = goBodyPaths(
      at.node("app/app.go", "func touch", "function_declaration"),
      reading,
    );

    expect(touched.fallthroughConditions).toEqual([
      [
        {
          sourceText: "skip",
          structured: {
            type: "truthinessCheck",
            subject: { type: "unresolved", sourceText: "skip" },
            negated: false,
          },
          polarity: "negative",
          source: "earlyReturn",
        },
      ],
    ]);
  });

  it("follows a test kept in a local variable, and stops when the variable is reassigned", async () => {
    const at = await project(`package app

type reply struct {
	StatusCode int
}

func kept(resp *reply, other bool) string {
	ok := resp.StatusCode >= 200 && resp.StatusCode < 300
	if !ok {
		return "bad"
	}
	again := ok
	if !again {
		return "bad2"
	}
	changed := resp.StatusCode == 200
	if other {
		changed = false
	}
	if !changed {
		return "changed"
	}
	return "good"
}
`);
    const reading = bodyReadingIn(at, at.path("app/app.go"));
    if (reading === null) {
      throw new Error("app.go was not read");
    }
    const paths = goBodyPaths(
      at.node("app/app.go", "func kept", "function_declaration"),
      reading,
    );

    const statusRange = {
      type: "compound",
      op: "and",
      operands: [
        {
          type: "comparison",
          left: {
            type: "dependency",
            name: "resp",
            accessChain: ["StatusCode"],
          },
          op: "gte",
          right: { type: "literal", value: 200 },
        },
        {
          type: "comparison",
          left: {
            type: "dependency",
            name: "resp",
            accessChain: ["StatusCode"],
          },
          op: "lt",
          right: { type: "literal", value: 300 },
        },
      ],
    };

    expect(paths.exits[0]?.paths[0]?.unitConditions[0]?.structured).toEqual({
      type: "negation",
      operand: statusRange,
    });
    expect(paths.exits[1]?.paths[0]?.unitConditions[1]?.structured).toEqual({
      type: "negation",
      operand: statusRange,
    });
    expect(paths.exits[2]?.paths[0]?.unitConditions.at(-1)?.structured).toEqual(
      {
        type: "negation",
        operand: {
          type: "truthinessCheck",
          subject: { type: "unresolved", sourceText: "changed" },
          negated: false,
        },
      },
    );
  });
});
