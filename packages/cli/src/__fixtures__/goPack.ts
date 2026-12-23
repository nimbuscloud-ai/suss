/**
 * A made-up pack for a Go router, and the rows that list it, for the
 * tests of a pack in a language the CLI doesn't run.
 */

import { DECLARATIONS } from "@suss/packs/declarations";

import { BUILTIN_FRAMEWORKS, PACK_LANGUAGE } from "../extract.js";

import type { PackDeclaration } from "@suss/ir-core";

export const GO_PACK = "acme-router";

export const GO_MODULE = "example.com/acme/router/v2";

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-acme-router",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [{ ecosystem: "go", name: GO_MODULE }],
  shippedWith: "go",
  reads: "Routes registered on an Acme router (Go).",
};

export default function acmeRouter(): { name: string } {
  return { name: GO_PACK };
}

/** Lists the pack the way a shipped one is, and returns what takes it off again. */
export function listGoPack(): () => void {
  const declarations = DECLARATIONS as Record<string, PackDeclaration>;
  BUILTIN_FRAMEWORKS[GO_PACK] = import.meta.url;
  PACK_LANGUAGE[GO_PACK] = "go";
  declarations[import.meta.url] = declares;
  return () => {
    delete BUILTIN_FRAMEWORKS[GO_PACK];
    delete PACK_LANGUAGE[GO_PACK];
    delete declarations[import.meta.url];
  };
}
