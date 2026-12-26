/**
 * A made-up pack for a Java router, and the rows that list it, for the
 * tests of a pack in a language the CLI doesn't run.
 */

import { DECLARATIONS } from "@suss/packs/declarations";

import { BUILTIN_FRAMEWORKS, PACK_LANGUAGE } from "../extract.js";

import type { Ecosystem, PackDeclaration, PackLanguage } from "@suss/ir-core";

export const JAVA_PACK = "acme-router";

export const JAVA_LIBRARY = "acme_routes";

/** A pack written for a later suss can be for a language this one has no entry for. */
const JAVA = "java" as PackLanguage;

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-acme-router",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [{ ecosystem: "maven" as Ecosystem, name: JAVA_LIBRARY }],
  shippedWith: JAVA,
  reads: "Routes registered on an Acme router (Java).",
};

export default function acmeRouter(): { name: string } {
  return { name: JAVA_PACK };
}

/** Lists the pack the way a shipped one is, and returns what takes it off again. */
export function listJavaPack(): () => void {
  const declarations = DECLARATIONS as Record<string, PackDeclaration>;
  BUILTIN_FRAMEWORKS[JAVA_PACK] = import.meta.url;
  PACK_LANGUAGE[JAVA_PACK] = JAVA;
  declarations[import.meta.url] = declares;
  return () => {
    delete BUILTIN_FRAMEWORKS[JAVA_PACK];
    delete PACK_LANGUAGE[JAVA_PACK];
    delete declarations[import.meta.url];
  };
}
