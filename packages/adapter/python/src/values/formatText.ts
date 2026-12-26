/**
 * How Python writes a value into a format string: `"/%s" % v`,
 * `"/{:02d}".format(v)` and `f"/{v!r}"`. All three end a placeholder the
 * same way, so they share one table.
 */

import {
  asText,
  filled,
  formatPieces,
  literalOf,
  percentLetters,
  quoted,
} from "@suss/values";

import { pythonConstantText } from "./constantText.js";

import type { FormatArguments, SpecLetters, Value } from "@suss/values";

export const pythonLetters: SpecLetters = {
  ...percentLetters(pythonConstantText),
  "": (value) => asText(value, pythonConstantText),
  r: (value) => quoted(value, "'", pythonConstantText),
};

/** `{}`, `{0}`, `{name!r}` and `{:02d}`, and a doubled brace. It matches any other brace alone, one around a `{:{}}` too. */
const BRACE_FORM =
  /(?<brace>\{\{|\}\})|\{(?<takes>[^{}!:]*)(?:!(?<conversion>[a-z]))?(?::(?<format>(?:[^{}]|\{[^{}]+\})*))?\}|[{}]/g;

/** `"/{}/x".format(a)` and `"/{name}".format(name=a)`. */
export function braceFormatted(template: Value, args: FormatArguments): Value {
  const literal = literalOf(template);
  const pieces =
    literal === null
      ? null
      : formatPieces(
          literal,
          BRACE_FORM,
          ({ brace, takes, conversion = "", format = "" }) => {
            if (brace !== undefined) {
              return { text: brace.slice(1) };
            }
            return takes === undefined
              ? null
              : { takes: argumentOf(takes), spec: conversion + format };
          },
        );
  return filled(pieces, args, pythonLetters);
}

function argumentOf(takes: string): number | string | null {
  if (takes === "") {
    return null;
  }
  return /^\d+$/.test(takes) ? Number(takes) : takes;
}
