/**
 * The wider paths of a route whose path has a part suss couldn't read,
 * and which requests those paths take.
 */

import { describe, expect, it } from "vitest";

import { routePathsMeet } from "./rest.js";
import { pathsForAnyValueOf, unreadPastBase } from "./unreadPathPart.js";

describe("pathsForAnyValueOf", () => {
  it.each([
    ["a segment at the end", "/admin/{X}", ["/admin/{X*}"]],
    ["a segment in the middle", "/admin/{X}/users", ["/admin/{X+}/users"]],
    ["a joined list", "/admin/{X*}/users", ["/admin/{X*}/users"]],
    ["text in front", "/pages{X}", ["/pages*"]],
    ["text in front, then more", "/v{X}/orders", ["/v*/orders"]],
    ["text after it", "/files/{X}.json", ["/files/*.json"]],
    ["text on both sides", "/a{X}b/c", ["/a*b/c", "/a*/*b/c"]],
    ["two in one segment", "/{X}-{X}", ["/{X*}"]],
    ["a base path in front", "{X}/orders", ["{X}/orders"]],
    ["a path parameter", "/orders/{id}/{X}", ["/orders/{id}/{X*}"]],
    ["none", "/orders/{id}", ["/orders/{id}"]],
  ])("widens %s", (_what, path, wider) => {
    expect(pathsForAnyValueOf(["X"], path)).toEqual(wider);
  });

  const takes = (path: string, request: string): boolean =>
    pathsForAnyValueOf(["X"], path).some((one) => routePathsMeet(one, request));

  it.each([
    ["/v{X}/orders", "/v1/orders", true],
    ["/v{X}/orders", "/v1/beta/orders", true],
    ["/v{X}/orders", "/orders", false],
    ["/v{X}/orders", "/w1/orders", false],
    ["/a{X}b", "/a1b", true],
    ["/a{X}b", "/a1/2/3b", true],
    ["/a{X}b", "/a1/2/3c", false],
    ["/a{X}b", "/c1/2/3b", false],
    ["/pages{X}", "/pages", true],
    ["/pages{X}", "/pages/help", true],
    ["/pages{X}", "/page", false],
    ["/admin/{X}/users", "/admin/a/b/users", true],
    ["/admin/{X}/users", "/admin/users", false],
    ["/admin/{X}", "/admin", true],
    ["/admin/{X}", "/orders", false],
    ["/users/:id/{X}", "/users/1/a/b", true],
  ])("%s takes %s: %s", (path, request, taken) => {
    expect(takes(path, request)).toBe(taken);
  });
});

describe("unreadPastBase", () => {
  it.each([
    ["{BASE}/v{X}/orders/{id}", ["X"]],
    ["/{BASE}/{X*}", ["BASE", "X"]],
    ["{BASE}", []],
  ])("gives the unread holes that are widened in %s", (path, widened) => {
    expect(unreadPastBase(["BASE", "X"], path)).toEqual(widened);
  });
});
