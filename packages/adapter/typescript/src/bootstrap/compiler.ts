/**
 * The TypeScript compiler, loaded the first time something asks for it.
 *
 * No other module a command loads takes longer than this one. The code
 * that finds a project's files and its tsconfig runs in commands that may
 * never read a tsconfig, so that code gets the compiler here and
 * imports only types from ts-morph.
 */

import { createRequire } from "node:module";

import type { ts } from "ts-morph";

const load = createRequire(import.meta.url);

/** The same copy an import of ts-morph gives, because ts-morph is one CommonJS file. */
export function compiler(): typeof ts {
  return (load("ts-morph") as typeof import("ts-morph")).ts;
}
