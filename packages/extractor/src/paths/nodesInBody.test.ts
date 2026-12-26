import { describe, expect, it } from "vitest";

import {
  attempt,
  back,
  bodyOf,
  call,
  end,
  QUESTIONS,
  run,
  signature,
  unread,
  when,
} from "./__fixtures__/smallBodies.js";
import {
  type BodyWithNodes,
  type PathsToNodes,
  pathsToNodes,
  sitesOfNodes,
} from "./nodesInBody.js";
import { statementsOfPaths } from "./statementsOfPaths.js";

import type { Body } from "@suss/resolution/body";
import type { PathTarget } from "./nodesInBody.js";
import type { Span } from "./statementPlaces.js";

/** The nodes are the parts of a small body, and each offset is a line. */
const readerOf = (body: Body): BodyWithNodes<Span, string> => ({
  read: (asked) => statementsOfPaths(body, asked, QUESTIONS),
  spanOf: ({ start, end: last }) => ({ start, end: last }),
  lineOf: (offset) => offset,
});

const listed = (
  { byTerminal }: PathsToNodes<Span, string>,
  one: PathTarget<Span, string> | null | undefined,
): string[] | null =>
  one === null || one === undefined
    ? null
    : (byTerminal.get(one)?.map(signature) ?? null);

describe("pathsToNodes", () => {
  it("lists the paths to an end and to a call, and what each path passed", () => {
    const [save, set, done] = [call("save"), call("set"), call("done")];
    const body = bodyOf((self) => [
      when("a", [run(save), run(set)]),
      back(self, done),
    ]);
    const found = pathsToNodes(readerOf(body), {
      ends: [done],
      calls: [save],
      marks: [set],
    });
    expect(listed(found, done)).toEqual(["a", "not a"]);
    expect(listed(found, found.callEnds[0])).toEqual(["a"]);
    expect(found.marks.get(done)).toEqual([[found.markEnds[0]], []]);
  });

  it("files two calls of one statement under the same thing", () => {
    const [one, other] = [call("one"), call("other")];
    const body = bodyOf((self) => [run(call("both", one, other)), end(self)]);
    const { callEnds } = pathsToNodes(readerOf(body), {
      ends: [],
      calls: [one, other],
    });
    expect(callEnds[0]).not.toBeNull();
    expect(callEnds[0]).toBe(callEnds[1]);
  });

  // `return abort(404)`
  it("gives paths only to the first of several ends that one statement leaves with", () => {
    const quit = call("quit");
    const body = bodyOf((self) => [back(self, quit)]);
    const returned = body.steps[0] as Span;
    const found = pathsToNodes(readerOf(body), { ends: [returned, quit] });
    expect(listed(found, quit)).toEqual(["always"]);
    expect(listed(found, returned)).toBeNull();
  });

  // `return found or abort(404)`
  it("gives paths to both when the first leaves only sometimes", () => {
    const check = call("check");
    const body = bodyOf((self) => [back(self, check)]);
    const returned = body.steps[0] as Span;
    const found = pathsToNodes(readerOf(body), { ends: [returned, check] });
    expect(listed(found, check)).toEqual(["not check"]);
    expect(listed(found, returned)).toEqual(["check"]);
  });

  it("lets a cleanup that returns replace an end, and not a call that ran", () => {
    const [early, save, last] = [call("early"), call("save"), call("last")];
    const body = bodyOf((self) => [
      attempt([when("a", [back(self, early)]), run(save)], [], {
        cleanup: [back(self, last)],
      }),
    ]);
    const found = pathsToNodes(readerOf(body), {
      ends: [early, last],
      calls: [save],
    });
    expect(listed(found, early)).toBeNull();
    expect(listed(found, last)).toEqual(["always"]);
    expect(listed(found, found.callEnds[0])).toEqual(["not a"]);
  });

  it("says why when a path ends in syntax that has no steps", () => {
    const [early, last] = [call("early"), call("last")];
    const body = bodyOf((self) => [
      unread(back(self, early)),
      back(self, last),
    ]);
    const found = pathsToNodes(readerOf(body), {
      ends: [last],
      calls: [early],
    });
    expect(found.degraded).toContain("syntax without steps");
    expect(found.callEnds).toEqual([early]);
    expect(found.byTerminal.get(last)).toHaveLength(1);
  });
});

describe("sitesOfNodes", () => {
  it("places two nodes of one statement where the statement starts, under its guards", () => {
    const [one, other] = [call("one"), call("other")];
    const both = run(call("both", one, other));
    const body = bodyOf((self) => [when("a", [both]), end(self)]);
    const sites = sitesOfNodes(readerOf(body), [one, other]);
    expect(sites.plainSiteOf(one)).toMatchObject({
      line: both.start,
      preconditions: [{ sourceText: "a", polarity: "positive" }],
    });
    expect(sites.plainSiteOf(other)).toEqual(sites.plainSiteOf(one));
  });

  it("says which try a cleanup is for", () => {
    const close = call("close");
    const tried = attempt([run("save")], [], { cleanup: [run(close)] });
    const body = bodyOf((self) => [tried, end(self)]);
    expect(
      sitesOfNodes(readerOf(body), [close]).plainSiteOf(close).cleansUpFrom,
    ).toBe(tried.start);
  });

  it("places a node by its own line when the paths can't be read", () => {
    const [early, save] = [call("early"), call("save")];
    const body = bodyOf((self) => [unread(back(self, early)), run(save)]);
    expect(
      sitesOfNodes(readerOf(body), [save]).plainSiteOf(save),
    ).toMatchObject({ line: save.start });
  });
});
