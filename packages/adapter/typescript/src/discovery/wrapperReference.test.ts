import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { listingOf } from "./libraryWrapperReading.js";
import { referenceFor } from "./wrapperReference.js";

import type { WrapperReference } from "@suss/behavioral-ir";
import type { LibraryWrapper } from "@suss/extractor";

const listed = (
  module: string,
  versions: string,
  refuses: LibraryWrapper["refuses"],
): LibraryWrapper => ({
  module,
  name: "default",
  versions: { library: module, versions },
  refuses,
});

const LISTED = [
  listed("acme-key", ">=1.0.0 <3.0.0", [{ when: "no key", status: 401 }]),
  listed("acme-log", "*", []),
];

/** How a route refers to the first argument of `apply(...)`, a guard that runs before it. */
function reference(
  written: string,
  version = "2.0.0",
): WrapperReference | null {
  const project = createTestProject();
  project
    .getFileSystem()
    .writeFileSync(
      "/app/package.json",
      JSON.stringify({ dependencies: { "acme-key": version } }),
    );
  project.createSourceFile(
    "/app/keys.ts",
    "export declare function requireKey(): unknown;",
  );
  const file = project.createSourceFile(
    "/app/routes.ts",
    `
      import key from "acme-key";
      import log from "acme-log";
      import * as roles from "acme-roles";
      import { requireKey } from "./keys";
      const required = key();
      apply(${written});
    `,
  );
  const call = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((one) => one.getExpression().getText() === "apply");
  const [node] = call?.getArguments() ?? [];
  if (node === undefined) {
    throw new Error("the code has no `apply(...)`");
  }
  return referenceFor(
    node,
    { what: "guard", runs: "before" },
    listingOf(LISTED),
    new ResolutionStore(),
  );
}

const unread = (callee: string) => ({ callee, kind: "guard", runs: "before" });

describe("referenceFor", () => {
  it.each([["key()"], ["required"]])(
    "has what the library sends for %s",
    (written) => {
      expect(reference(written)).toEqual({
        file: "acme-key",
        name: "guard key",
        library: { refuses: [{ when: "no key", status: 401 }] },
      });
    },
  );

  it("is nothing for one that never responds", () => {
    expect(reference("log()")).toBeNull();
  });

  it("is unread for a version of the library the list doesn't have", () => {
    expect(reference("key()", "4.0.0")).toEqual({
      file: "acme-key",
      name: "guard key",
      unread: unread("key"),
    });
  });

  it("is unread for a package the list doesn't have, and says which", () => {
    expect(reference('roles.only("admin")')).toEqual({
      file: "acme-roles",
      name: "guard roles.only",
      unread: unread("roles.only"),
    });
  });

  it("is unread for a function of the project's without a body, in the file that has it", () => {
    expect(reference("requireKey()")).toEqual({
      file: expect.stringContaining("keys.ts"),
      name: "guard requireKey",
      unread: unread("requireKey"),
    });
  });
});
