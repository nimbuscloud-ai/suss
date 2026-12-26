import { describe, expect, it } from "vitest";

import { constant, hole, literalOf, text } from "@suss/values";

import { render } from "./__fixtures__/evaluatedProject.js";
import {
  cleanPath,
  joinedPath,
  joinedUrl,
  joinPathLiterals,
  joinUrlLiterals,
  sprintf,
} from "./library.js";

describe("path.Clean and path.Join", () => {
  it.each([
    ["", "."],
    ["a//b/./c/", "a/b/c"],
    ["/../a", "/a"],
    ["a/../..", ".."],
    ["../../a/b/..", "../../a"],
    ["/", "/"],
  ])("cleans %j to %j", (written, cleaned) => {
    expect(cleanPath(written)).toBe(cleaned);
  });

  it.each([
    [["a", "b/../c"], "a/c"],
    [["", ""], ""],
    [["", "a"], "a"],
    [["a", ""], "a"],
    [["/", "a"], "/a"],
    [["a/", "/b"], "a/b"],
    [["/api/", "v1", "../v2", "orders/"], "/api/v2/orders"],
  ])("joins %j to %j", (elements, joined) => {
    expect(joinPathLiterals(elements)).toBe(joined);
  });

  it("keeps the slashes around a hole and leaves out an empty element", () => {
    const joined = joinedPath(
      [text("/api/"), text(""), hole("id"), text("items/")],
      false,
    );
    expect(render(joined)).toBe("/api/{id}/items");
  });

  it("gives a sound reader a hole for a join with a hole in it", () => {
    expect(render(joinedPath([text("/api"), hole("id")], true))).toBe(
      "{value}",
    );
  });
});

describe("url.JoinPath", () => {
  it.each([
    ["https://x.test", ["a"], "https://x.test/a"],
    ["https://x.test/a/", ["b", "c/"], "https://x.test/a/b/c/"],
    ["https://x.test/a", ["../b"], "https://x.test/b"],
    ["https://x.test/a", [""], "https://x.test/a"],
    ["/rel", ["a"], "/rel/a"],
  ])("joins %j and %j to %j", (base, elements, joined) => {
    expect(joinUrlLiterals(base, elements)).toBe(joined);
  });

  it.each([
    ["https://x.test/a b", ["c"]],
    ["relative", ["c"]],
    ["https://x.test/a", ["%2F"]],
  ])("leaves %j joined with %j unread", (base, elements) => {
    expect(joinUrlLiterals(base, elements)).toBeNull();
  });

  it("gives back the URL and a nil error for literals", () => {
    const value = joinedUrl([text("https://x.test/v1"), text("orders")], false);
    expect(value.kind).toBe("sequence");
    const [url, err] = value.kind === "sequence" ? value.items : [];
    expect(url === undefined ? null : literalOf(url.value)).toBe(
      "https://x.test/v1/orders",
    );
    expect(err?.value).toEqual({ kind: "constant", options: [null] });
  });

  it("writes a template URL for a hole and keeps the scheme's slashes", () => {
    const value = joinedUrl(
      [hole("base"), text("/orders/"), hole("id")],
      false,
    );
    const [url] = value.kind === "sequence" ? value.items : [];
    expect(url === undefined ? "" : render(url.value)).toBe(
      "{base}/orders/{id}",
    );
    const literalBase = joinedUrl([text("https://x.test/"), hole("id")], false);
    const [joined] = literalBase.kind === "sequence" ? literalBase.items : [];
    expect(joined === undefined ? "" : render(joined.value)).toBe(
      "https://x.test/{id}",
    );
  });

  it("gives back a base it can't read when nothing is joined to it", () => {
    const value = joinedUrl([hole("base")], false);
    const [url] = value.kind === "sequence" ? value.items : [];
    expect(url === undefined ? "" : render(url.value)).toBe("{base}");
  });

  it("leaves a base with a query unread", () => {
    const value = joinedUrl([text("https://x.test/?q=1"), hole("id")], false);
    const [url] = value.kind === "sequence" ? value.items : [];
    expect(url?.value.kind).toBe("hole");
  });
});

describe("fmt.Sprintf", () => {
  it("writes %s, %v and %d of known values the way Go does", () => {
    expect(
      render(
        sprintf(text("%s-%d-%v-%v-%v-%%"), [
          text("a"),
          constant(3),
          constant(8),
          constant(null),
          constant(true),
        ]),
      ),
    ).toBe("a-3-8-<nil>-true-%");
  });

  it("writes a format with no verb as it is, and %v of a string as the string", () => {
    expect(render(sprintf(text("/plain"), []))).toBe("/plain");
    expect(render(sprintf(text("/%v"), [text("a")]))).toBe("/a");
  });

  it("writes a width with zeros, for an integer alone", () => {
    const args = [constant(5), constant(-5), text("a")];
    expect(render(sprintf(text("/%02d/%05d/%05s"), args))).toBe(
      "/05/-0005/{value}",
    );
  });

  it("leaves a format it doesn't know unread", () => {
    expect(sprintf(hole("format"), [text("a")]).kind).toBe("hole");
  });

  it("names a hole after the argument of a verb it doesn't write", () => {
    expect(
      render(
        sprintf(text("/%x/%5d/%s"), [hole("key"), constant(3), hole("id")]),
      ),
    ).toBe("/{key}/{value}/{id}");
  });

  it.each([
    ["%[1]s", [text("a")]],
    ["%*d", [constant(3), constant(4)]],
    ["%s", [text("a"), text("b")]],
    ["%s %s", [text("a")]],
  ])("leaves %j with arguments it can't pair up unread", (format, args) => {
    expect(sprintf(text(format), args).kind).toBe("hole");
  });
});
