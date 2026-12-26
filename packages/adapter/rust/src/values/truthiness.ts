import { everyOption, truthinessFrom } from "@suss/values";

/** For a value that never settles a choice by itself. */
export const unsettled = (): null => null;

/**
 * Rust's rule for a condition: it is always a `bool`, so only `true` and
 * `false` settle a branch. No other value counts as true or false, not
 * even an empty string or a zero.
 */
export const rustTruthiness = truthinessFrom({
  constant: ({ options }) =>
    options.every((option) => typeof option === "boolean")
      ? everyOption(options, (option) => option === true)
      : null,
  string: unsettled,
  sequence: unsettled,
  unbounded: unsettled,
  record: unsettled,
  hole: unsettled,
  ref: unsettled,
  deferred: unsettled,
});
