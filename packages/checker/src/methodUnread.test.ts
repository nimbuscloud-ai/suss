import { describe, expect, it } from "vitest";

import { restBinding } from "@suss/behavioral-ir";

import {
  consumer,
  provider,
  response,
  transition,
} from "./__fixtures__/pairs.js";
import { confidenceOf } from "./confidence.js";
import { checkAll } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** A route that returns 500 and 200, so a caller that handles neither has a finding. */
function routeAt(
  name: string,
  method: string,
  path: string,
): BehavioralSummary {
  const summary = provider(name, [
    transition("t-500", { output: response(500) }),
    transition("t-200", { output: response(200), isDefault: true }),
  ]);
  return {
    ...summary,
    identity: {
      ...summary.identity,
      boundaryBinding: restBinding({
        transport: "http",
        method,
        path,
        recognition: "ts-rest",
      }),
    },
  };
}

function callAt(
  name: string,
  method: string | null,
  path: string,
): BehavioralSummary {
  const summary = consumer(name, [
    transition("ct-default", {
      output: { type: "return", value: null },
      isDefault: true,
    }),
  ]);
  return {
    ...summary,
    identity: {
      ...summary.identity,
      boundaryBinding: restBinding({
        transport: "http",
        method,
        path,
        recognition: "fetch",
      }),
    },
  };
}

const REASON =
  "suss could not read the method this call sends (src/ui/UserPage.ts:1)";

describe("a call whose method suss could not read", () => {
  it("pairs with the one route at its path, and every finding on the pair is low with the call's file and line", () => {
    const result = checkAll([
      routeAt("getUser", "GET", "/users/{id}"),
      callAt("UserPage", null, "/users/{id}"),
    ]);

    expect(result.pairs).toEqual([
      {
        key: "GET /users/{id}",
        provider: "src/handlers/getUser.ts::getUser",
        consumer: "src/ui/UserPage.ts::UserPage",
      },
    ]);
    expect(result.findings.map((f) => f.kind)).toContain(
      "unhandledProviderCase",
    );
    for (const finding of result.findings) {
      expect(confidenceOf(finding)).toMatchObject({ level: "low" });
      expect(confidenceOf(finding).reasons).toContain(REASON);
    }
  });

  it("is not paired, and is listed as unchecked with the methods, when the routes at its path serve several", () => {
    const result = checkAll([
      routeAt("getUser", "GET", "/users/{id}"),
      routeAt("deleteUser", "DELETE", "/users/{id}"),
      callAt("UserPage", null, "/users/{id}"),
    ]);

    expect(result.pairs).toEqual([]);
    expect(result.findings).toEqual([]);
    expect(result.unchecked.routes).toEqual([
      {
        consumer: "src/ui/UserPage.ts::UserPage",
        name: "UserPage",
        call: "(method unread) /users/{id}",
        reason: `${REASON}, and the routes at its path serve DELETE and GET`,
      },
    ]);
  });

  it("counts a route that serves every method as a method of its own", () => {
    const result = checkAll([
      routeAt("anyUser", "*", "/users/{id}"),
      routeAt("getUser", "GET", "/users/{id}"),
      callAt("UserPage", null, "/users/{id}"),
    ]);

    expect(result.pairs).toEqual([]);
    expect(result.unchecked.routes.map((u) => u.reason)).toEqual([
      `${REASON}, and the routes at its path serve * and GET`,
    ]);
  });

  it("leaves a call whose method suss read unpaired from a route under another method, as before", () => {
    const result = checkAll([
      routeAt("deleteUser", "DELETE", "/users/{id}"),
      callAt("UserPage", "GET", "/users/{id}"),
    ]);

    expect(result.pairs).toEqual([]);
    expect(result.unchecked.routes).toEqual([]);
  });
});
