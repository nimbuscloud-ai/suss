import { describe, expect, it } from "vitest";

import { createStrictTestProject } from "@suss/test-project";

import { extractShape } from "./shapes/shapes.js";
import { resolveSubject } from "./subjects.js";

import type { Expression } from "ts-morph";

const SECRET = "Example-Value-1";

const DECLARED = `
const API_TOKEN = "${SECRET}";
const QUEUE = "${SECRET}";
const TOKEN_TYPE = "bearer";
const settings = { password: "${SECRET}", region: "us" };
function apiKey() { return "${SECRET}"; }
function checkToken() { return "${SECRET}"; }
`;

/** The expression, written in a function after the declarations. */
function expression(source: string): Expression {
  const file = createStrictTestProject().createSourceFile(
    "in.ts",
    `${DECLARED}\nfunction unit() { return ${source}; }`,
  );
  return file
    .getFunctionOrThrow("unit")
    .getStatements()[0]
    .getFirstChildOrThrow((node) => node.getText() === source) as Expression;
}

const hidden = { type: "literal", value: SECRET, secrets: [SECRET] };

describe("a text read under the name of a secret", () => {
  it.each(["API_TOKEN", "settings.password", "apiKey()", "(API_TOKEN)"])(
    "is marked in the type of %s",
    (source) => {
      expect(extractShape(expression(source))).toMatchObject(hidden);
    },
  );

  it.each(["QUEUE", "TOKEN_TYPE", "settings.region", "checkToken()"])(
    "isn't marked in the type of %s",
    (source) => {
      expect(extractShape(expression(source))).not.toHaveProperty("secrets");
    },
  );

  it("is marked where a condition compares it", () => {
    const subjectOf = (source: string) => {
      const node = expression(source);
      return resolveSubject(node, node.getParentOrThrow());
    };
    expect(subjectOf("API_TOKEN")).toMatchObject(hidden);
    expect(subjectOf("QUEUE")).not.toHaveProperty("secrets");
  });
});
