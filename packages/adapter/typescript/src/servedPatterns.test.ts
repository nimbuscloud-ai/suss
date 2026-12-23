import { describe, expect, it } from "vitest";

import { pathToRegexpSource } from "./servedPatterns.js";

function matches(pattern: string, path: string): boolean {
  const source = pathToRegexpSource(pattern);
  if (source === null) {
    throw new Error(`${pattern} did not read`);
  }
  return new RegExp(source).test(path);
}

describe("a Next.js matcher read as a regular expression", () => {
  it("leaves out the paths a negative lookahead names", () => {
    const matcher = "/((?!api/|_next/|favicon.ico).*)";

    expect(matches(matcher, "/orders/7")).toBe(true);
    expect(matches(matcher, "/")).toBe(true);
    expect(matches(matcher, "/api/orders/7")).toBe(false);
    expect(matches(matcher, "/favicon.ico")).toBe(false);
  });

  it("takes the slash before a parameter that repeats or is optional along with it", () => {
    expect(matches("/docs/:path*", "/docs")).toBe(true);
    expect(matches("/docs/:path*", "/docs/a/b")).toBe(true);
    expect(matches("/docs/:path+", "/docs")).toBe(false);
    expect(matches("/docs/:path+", "/docs/a")).toBe(true);
    expect(matches("/docs/:lang?", "/docs")).toBe(true);
    expect(matches("/docs/:lang?", "/docs/en")).toBe(true);
    expect(matches("/docs/:lang?", "/docs/en/intro")).toBe(false);
  });

  it("keeps a parameter's own expression and an escaped character", () => {
    expect(matches("/blog/:slug(\\d+)", "/blog/42")).toBe(true);
    expect(matches("/blog/:slug(\\d+)", "/blog/hello")).toBe(false);
    expect(matches("/a\\.b/(x|y)", "/a.b/y")).toBe(true);
  });

  it("does not read a brace group or a group left open", () => {
    expect(pathToRegexpSource("/blog{/:post}?")).toBeNull();
    expect(pathToRegexpSource("/blog/(a|b")).toBeNull();
  });
});
