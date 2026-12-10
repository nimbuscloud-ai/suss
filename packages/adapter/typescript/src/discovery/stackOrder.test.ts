import { type CallExpression, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { orderOf } from "./stackOrder.js";

function callsIn(code: string): CallExpression[] {
  const project = createTestProject();
  const file = project.createSourceFile("/app/app.ts", code);
  return file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => call.getExpression().getText().startsWith("app."));
}

describe("orderOf", () => {
  it("orders two registrations in one function by where they are written", () => {
    const [first, second] = callsIn(`
      declare const app: any;
      app.get("/items", () => {});
      app.use(() => {});
    `);
    if (first === undefined || second === undefined) {
      throw new Error("fixture must contain two calls");
    }
    expect(
      orderOf({ call: first, position: 1 }, { call: second, position: 0 }),
    ).toBe("before");
    expect(
      orderOf({ call: second, position: 0 }, { call: first, position: 1 }),
    ).toBe("after");
  });

  it("orders two things registered in one call by their argument positions", () => {
    const [call] = callsIn(`
      declare const app: any;
      app.use("/api", () => {}, () => {});
    `);
    if (call === undefined) {
      throw new Error("fixture must contain a call");
    }
    expect(orderOf({ call, position: 1 }, { call, position: 2 })).toBe(
      "before",
    );
    expect(orderOf({ call, position: 1 }, { call, position: 1 })).toBe(
      "unknown",
    );
  });

  it("gives no order between registrations in different functions", () => {
    const [inside, outside] = callsIn(`
      declare const app: any;
      function routes() {
        app.get("/items", () => {});
      }
      app.use(() => {});
    `);
    if (inside === undefined || outside === undefined) {
      throw new Error("fixture must contain two calls");
    }
    expect(
      orderOf({ call: inside, position: 1 }, { call: outside, position: 0 }),
    ).toBe("unknown");
  });
});
