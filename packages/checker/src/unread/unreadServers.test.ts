import { describe, expect, it } from "vitest";

import { unreadServersBeside } from "./unreadServers.js";

import type { UnreadPart, UnreadSide } from "@suss/behavioral-ir";

const SERVES: UnreadSide = { semantics: "rest", role: "provider" };
const CALLS: UnreadSide = { semantics: "rest", role: "consumer" };
const at = (...sides: UnreadSide[]) => ({ directory: ".", sides });

describe("code a run didn't read that could serve a route", () => {
  it.each<[string, UnreadPart, string]>([
    [
      "a server outside every project",
      {
        kind: "sourceOutsideProjects",
        ...at(),
        projects: ["install"],
        count: 641,
        example: "src/app.js",
        serves: { pack: "express", file: "src/webserver.js" },
      },
      "src/webserver.js, which the express pack would read",
    ],
    [
      "a read that failed",
      {
        kind: "readFailed",
        ...at(SERVES),
        command: "suss extract -f express",
        reason: "it stopped with an error",
      },
      "suss extract -f express",
    ],
    [
      "a pack that needs its config",
      {
        kind: "packNeedsConfig",
        ...at(SERVES, CALLS),
        pack: "aws-lambda",
        option: "template",
        example: '{ "template": "template.yaml" }',
      },
      "aws-lambda",
    ],
  ])("is %s", (_, part, said) => {
    expect(unreadServersBeside([], [part])).toEqual([
      expect.stringContaining(said),
    ]);
  });

  it.each<[string, UnreadPart]>([
    [
      "browser files outside every project",
      {
        kind: "sourceOutsideProjects",
        ...at(SERVES),
        projects: ["install"],
        count: 41,
        example: "themes/page.js",
      },
    ],
    [
      "a read of clients that failed",
      {
        kind: "readFailed",
        ...at(CALLS),
        command: "suss extract -f axios",
        reason: "it stopped with an error",
      },
    ],
    [
      "a language suss has no pack for",
      { kind: "projectNoPackRead", ...at(SERVES) },
    ],
  ])("isn't %s", (_, part) => {
    expect(unreadServersBeside([], [part])).toEqual([]);
  });
});
