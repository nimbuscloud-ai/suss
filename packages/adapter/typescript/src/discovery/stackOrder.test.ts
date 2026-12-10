import { type CallExpression, type Node, SyntaxKind } from "ts-morph";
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

describe("orderOf, through the calls that lead to each registration", () => {
  function fixture(code: string) {
    const project = createTestProject();
    const file = project.createSourceFile("/app/app.ts", code);
    const calls = file.getDescendantsOfKind(SyntaxKind.CallExpression);
    const named = (text: string): CallExpression[] =>
      calls.filter((call) => call.getText().startsWith(text));
    const at = (call: CallExpression | undefined) => {
      if (call === undefined) {
        throw new Error("fixture is missing a call");
      }
      return { call, position: 0 };
    };
    return { named, at };
  }

  it("orders two registrations at the calls of theirs written in one function", () => {
    const { named, at } = fixture(`
      declare const app: any;
      function routes() { app.get("/items", () => {}); }
      routes();
      app.use(() => {});
    `);
    const route = at(named("app.get")[0]);
    const use = at(named("app.use")[0]);
    const leadingTo = (call: Node) =>
      call === route.call ? [route.call, ...named("routes()")] : [call];
    expect(orderOf(use, route, leadingTo)).toBe("after");
    expect(orderOf(route, use, leadingTo)).toBe("before");
  });

  it("gives no order where a helper is called once before the other registration and once after", () => {
    const { named, at } = fixture(`
      declare const app: any;
      function routes() { app.get("/items", () => {}); }
      routes();
      app.use(() => {});
      routes();
    `);
    const route = at(named("app.get")[0]);
    const use = at(named("app.use")[0]);
    const leadingTo = (call: Node) =>
      call === route.call ? [route.call, ...named("routes()")] : [call];
    expect(orderOf(use, route, leadingTo)).toBe("unknown");
  });
});
