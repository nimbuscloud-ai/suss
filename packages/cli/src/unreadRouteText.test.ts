import { describe, expect, it } from "vitest";

import {
  unreadRouteGroupText,
  unreadRoutesHeading,
} from "./unreadRouteText.js";

import type { UnreadRoute, UnreadRouteCall } from "@suss/checker";

const route = (line: number, over: Partial<UnreadRoute> = {}): UnreadRoute => ({
  serves: "GET /admin/{path*}",
  provider: `src/server.ts::listReports#${line}`,
  name: "listReports",
  file: "src/server.ts",
  line,
  reason: "suss couldn't read the path this route is registered with",
  ...over,
});

const call = (id: string): UnreadRouteCall => ({
  consumer: `src/calls.ts::load${id}`,
  name: `load${id}`,
  call: `GET /admin/${id}`,
});

const sixOf = <T>(make: (n: number) => T): T[] => [1, 2, 3, 4, 5, 6].map(make);

describe("the calls a route suss couldn't read may take", () => {
  it("are listed under the route, with where it is and why it wasn't read", () => {
    expect(
      unreadRouteGroupText({ routes: [route(8)], calls: [call("a")] }, false),
    ).toBe(
      [
        "GET /admin/{path*} (listReports at src/server.ts:8): suss couldn't read the path this route is registered with",
        "    GET /admin/a, from src/calls.ts::loada",
      ].join("\n"),
    );
  });

  it("go under something beside the routes by its reason, which has the place", () => {
    const {
      name: _name,
      provider: _provider,
      ...config
    } = route(1, {
      serves: "ANY ?",
      reason: "suss couldn't read the object in next.config.js:4",
    });
    expect(
      unreadRouteGroupText({ routes: [config], calls: [call("a")] }, false),
    ).toBe(
      [
        "ANY ?: suss couldn't read the object in next.config.js:4",
        "    GET /admin/a, from src/calls.ts::loada",
      ].join("\n"),
    );
  });

  it("stop at five routes and five calls, unless every one was asked for", () => {
    const group = {
      routes: sixOf((line) => route(line)),
      calls: sixOf((n) => call(String(n))),
    };
    const short = unreadRouteGroupText(group, false).split("\n");
    expect(short).toHaveLength(12);
    expect(short[5]).toBe("  ... and 1 more route");
    expect(short.at(-1)).toBe("    ... and 1 more call");
    expect(unreadRouteGroupText(group, true).split("\n")).toHaveLength(12);
    expect(unreadRouteGroupText(group, true)).not.toContain("more");
  });

  it("count once when several routes may take the same call", () => {
    const group = (line: number, calls: UnreadRouteCall[]) => ({
      routes: [route(line)],
      calls,
    });
    expect(unreadRoutesHeading([group(1, [call("a")])])).toBe(
      "1 REST call was not compared, because a route suss couldn't read may take it:",
    );
    expect(
      unreadRoutesHeading([
        group(1, [call("a"), call("b")]),
        group(2, [call("a")]),
      ]),
    ).toBe(
      "2 REST calls were not compared, because a route suss couldn't read may take them:",
    );
  });
});
