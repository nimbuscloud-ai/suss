/**
 * A made-up pack for a Rust router, and the rows that list it, for the
 * tests of a pack in a language the CLI doesn't run.
 */

import { DECLARATIONS } from "@suss/packs/declarations";

import { BUILTIN_FRAMEWORKS, PACK_LANGUAGE } from "../extract.js";

import type { PackDeclaration } from "@suss/ir-core";

export const RUST_PACK = "acme-router";

export const RUST_CRATE = "acme_routes";

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-acme-router",
  sides: [{ semantics: "rest", role: "provider" }],
  dependencies: [{ ecosystem: "crates", name: RUST_CRATE }],
  shippedWith: "rust",
  reads: "Routes registered on an Acme router (Rust).",
};

export default function acmeRouter(): { name: string } {
  return { name: RUST_PACK };
}

/** Lists the pack the way a shipped one is, and returns what takes it off again. */
export function listRustPack(): () => void {
  const declarations = DECLARATIONS as Record<string, PackDeclaration>;
  BUILTIN_FRAMEWORKS[RUST_PACK] = import.meta.url;
  PACK_LANGUAGE[RUST_PACK] = "rust";
  declarations[import.meta.url] = declares;
  return () => {
    delete BUILTIN_FRAMEWORKS[RUST_PACK];
    delete PACK_LANGUAGE[RUST_PACK];
    delete declarations[import.meta.url];
  };
}
