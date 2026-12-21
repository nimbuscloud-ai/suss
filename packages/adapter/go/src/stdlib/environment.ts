/**
 * Go's environment as a read chain, which the adapter runs over every
 * body without a pack, since the standard library provides `os.Getenv`.
 * Go has no environment object a program reads entries off, only the
 * functions that read one variable, so the chain lists them under
 * `functions`. The defaulted rule asks the chain which calls read the
 * same variable, so the rule and the chain agree on what a read is. The
 * README says why `os.ExpandEnv` is left out.
 */

import { compile, global, runtimeReads } from "@suss/recognize";

import type { EntryMeaning, GetterMeaning } from "@suss/recognize";

export const GO_ENV_RECOGNITION = "go-env";

/** A read's callee is the call as the source writes it, `os.Getenv("PORT")`. */
const CONFIG: EntryMeaning = { reads: "config", callee: "site" };

/** Neither function takes a fallback. A missing variable reads as `""`, or as `ok` false. */
const GET: GetterMeaning = { key: { at: 0 } };

/** `os.Getenv("X")` and `os.LookupEnv("X")`. A missing variable raises nothing. */
export const ENVIRONMENT = runtimeReads({
  object: global("os.Environ"),
  entriesBy: "key",
})
  .entries({}, CONFIG)
  .functions({ "os.Getenv": GET, "os.LookupEnv": GET })
  .example('os.Getenv("DATABASE_URL")');

/** The chain as the hook the pack runner hands each call. */
export const environmentReads = compile(
  ENVIRONMENT.declared,
  GO_ENV_RECOGNITION,
);
