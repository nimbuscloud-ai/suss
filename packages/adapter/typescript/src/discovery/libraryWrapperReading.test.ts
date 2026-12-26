import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { knownWrapperOf } from "./libraryWrapperReading.js";

import type { LibraryWrapper } from "@suss/extractor";
import type { KnownWrapper, LibraryListing } from "./libraryWrapperReading.js";

const MODULE = "@acme/web";

const listed = (
  name: string,
  versions: string,
  refuses: LibraryWrapper["refuses"],
): LibraryWrapper => ({
  module: MODULE,
  name,
  versions: { library: MODULE, versions },
  refuses,
});

const LISTING: LibraryListing = {
  wrappers: [
    listed("basicAuth", ">=4.0.0 <6.0.0", [
      {
        when: "no credentials",
        status: 401,
        statusFrom: { at: 0, property: ["status"] },
        replacedBy: [{ at: 0, property: ["handler"] }],
        offWith: { argument: { at: 0, property: ["off"] }, is: true },
      },
    ]),
    listed("limit", ">=4.0.0 <6.0.0", [
      {
        when: "too many requests",
        status: 429,
        statusFrom: { at: 1, property: ["answer", "status"] },
        onlyWith: { argument: { at: 0 } },
      },
    ]),
    {
      ...listed("Limiter", ">=4.0.0 <6.0.0", [
        { when: "too many requests", status: 429, statusFrom: { at: 0 } },
      ]),
      method: "build",
    },
    listed("csrf", ">=4.0.0 <5.0.0", [{ when: "no token", status: 419 }]),
    listed("csrf", ">=5.0.0 <6.0.0", [{ when: "no token", status: 403 }]),
    {
      ...listed("default", "*", [
        {
          when: "no key",
          status: 401,
          offWith: [
            { argument: { at: 0 }, isFunction: true },
            { argument: { at: 1 }, isFunction: true },
          ],
        },
      ]),
      module: "acme-key",
    },
    { ...listed("*", "*", []), module: "acme-headers" },
    {
      ...listed("default", "*", [{ when: "too large", status: 413 }]),
      module: "acme-uploads",
      method: "*",
    },
  ],
  constants: { modules: [MODULE], values: { "Status.Busy": 409 } },
};

const PREAMBLE = `
  import * as web from "@acme/web";
  import { basicAuth, basicAuth as auth, csrf, limit, Limiter, Status } from "@acme/web";
  import { Limiter as OtherLimiter } from "some-limits";
  import key from "acme-key";
  import * as keys from "acme-key";
  import headers, { hsts } from "acme-headers";
  import uploads from "acme-uploads";
  import { given } from "./given";
  const required = require("acme-key");
  const upload = uploads({ dest: "files" });
  const strict = { status: 403 };
  const perUser = new Limiter().per("user");
  const looped = looped.per("user");
  function local() {}
`;

/** What the first argument of `apply(...)` comes to. */
function applied(written: string, version = "^4.2.0"): KnownWrapper | null {
  const project = createTestProject();
  project
    .getFileSystem()
    .writeFileSync(
      "/app/package.json",
      JSON.stringify({ dependencies: { [MODULE]: version } }),
    );
  project.createSourceFile("/app/given.ts", "export declare const given: any;");
  const file = project.createSourceFile(
    "/app/routes.ts",
    `${PREAMBLE}\napply(${written});`,
  );
  const call = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((one) => one.getExpression().getText() === "apply");
  const [node] = call?.getArguments() ?? [];
  if (node === undefined) {
    throw new Error("the code has no `apply(...)`");
  }
  return knownWrapperOf({ node, calls: [] }, LISTING, new ResolutionStore());
}

/** The statuses it sends, with the reason for one that isn't certain. */
function sentBy(written: string, version?: string): string[] | null {
  const outcomes = applied(written, version)?.outcomes ?? null;
  return outcomes === null
    ? null
    : outcomes.refuses.map(({ status, doubt }) =>
        [
          typeof status === "number" ? status : `(${status.unread})`,
          ...(doubt === undefined ? [] : [doubt]),
        ].join(": "),
      );
}

const UNSURE = (text: string, may: string) =>
  `suss couldn't read \`${text}\`, which may ${may}`;

describe("a library's wrapper where the code applies it", () => {
  it.each([
    ["the export itself", "basicAuth", ["401"]],
    ["what a call gives back", "basicAuth()", ["401"]],
    ["one through a namespace import", "web.basicAuth()", ["401"]],
    ["one under another name", "auth()", ["401"]],
    ["a status in an option", "basicAuth({ status: 403 })", ["403"]],
    ["options in a constant", "basicAuth(strict)", ["403"]],
    ["options spread into others", "basicAuth({ ...strict })", ["403"]],
    [
      "a status by the library's name for it",
      "basicAuth({ status: Status.Busy })",
      ["409"],
    ],
    [
      "an option that is undefined",
      "basicAuth({ status: undefined })",
      ["401"],
    ],
    ["an option that turns it off", "basicAuth({ off: true })", []],
    [
      "a function that sends the response",
      "basicAuth({ handler: () => {} })",
      ["(handler)"],
    ],
    [
      "an option inside another",
      "limit(local, { answer: { status: 503 } })",
      ["503"],
    ],
    ["nothing without the argument it needs", "limit()", []],
    ["a list as that argument", "limit([given])", ["429"]],
    [
      "one a builder makes",
      'new Limiter().per("user").within(10).build()',
      ["429"],
    ],
    ["the builder's own argument", "perUser.build(503)", ["503"]],
    ["a module's default export", 'key("a")', ["401"]],
    ["the same as a namespace", 'keys("a")', ["401"]],
    ["the same with require", 'required("a")', ["401"]],
    ["one that a callback turns off", "key(() => {})", []],
    ["one that a callback after the options does", "key({}, local)", []],
    ["any export of a module", "hsts()", []],
    ["a member of any export", "headers.policies.strict()", []],
    ["any method of what a call gives", 'upload.single("photo")', ["413"]],
    ["one in a call written there", 'uploads().fields(["a"])', ["413"]],
  ])("reads %s", (_, written, expected) => {
    expect(sentBy(written)).toEqual(expected);
  });

  it.each([
    ["the export's own name", "auth()", "basicAuth"],
    ["the name the code gives a module", 'required("a")', "required"],
    ["the same for any export", "headers()", "headers"],
    ["a method with what it's called on", "web.basicAuth()", "web.basicAuth"],
    ["the same through a variable", 'upload.single("a")', "upload.single"],
  ])("calls it by %s", (_, written, expected) => {
    expect(applied(written)?.calledAs).toBe(expected);
  });

  it.each([
    [
      "options from code it can't read",
      "basicAuth(given)",
      [`401: ${UNSURE("given", "change this response or turn it off")}`],
    ],
    [
      "a list spread into the call",
      "limit(...given)",
      [`429: ${UNSURE("...given", "change this response or turn it off")}`],
    ],
    [
      "a value that depends on another",
      "basicAuth({ status: given ? 403 : 409 })",
      [`401: ${UNSURE("given ? 403 : 409", "change this response")}`],
    ],
    [
      "an option another object may replace",
      "basicAuth({ status: 403, ...given })",
      [
        expect.stringMatching(
          /^40[13]: suss couldn't read .+, which may change this response or turn it off$/,
        ),
      ],
    ],
  ])("says what it couldn't read in %s", (_, written, expected) => {
    expect(sentBy(written)).toEqual(expected);
  });

  it.each([
    ["a function of the project", "local()"],
    ["an export the pack doesn't list", "web.cors()"],
    ["a builder that isn't finished", 'new Limiter().per("user")'],
    ["another package's builder", "new OtherLimiter().build()"],
    ["a builder's name with another method", "new Limiter().start()"],
    ["a variable made from itself", "looped.build()"],
  ])("gives nothing for %s", (_, written) => {
    expect(applied(written)).toBeNull();
  });

  it.each([
    ["^4.2.0", ["419"]],
    ["5.1.0", ["403"]],
    ["^6.0.0", null],
    [
      ">=4",
      [
        expect.stringMatching(/^419: .*doesn't know which version/),
        expect.stringMatching(/^403: .*doesn't know which version/),
      ],
    ],
  ])(
    "takes the entry for the version in package.json, %s",
    (version, expected) => {
      expect(sentBy("csrf()", version)).toEqual(expected);
    },
  );
});
