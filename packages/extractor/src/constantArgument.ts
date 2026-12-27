import { nameAtEndOf, secretsUnder, withSecrets } from "@suss/behavioral-ir";

import type { EffectArg } from "./index.js";

/** `API_KEY`, `settings.API_KEY` or `Settings::API_KEY`, and no literal such as `"key"` or `:key`. */
const NAME_IN_SOURCE = /^[\w$@][\w$.:@]*$/;

/**
 * The argument that suss took from a constant, which `source` is the name
 * of. When that's the name of a secret, the argument says that its text is
 * one. A value the evaluator read under its name says so already.
 */
export function readFromConstant(
  argument: EffectArg,
  source: string,
): EffectArg {
  if (argument?.kind !== "string" || !NAME_IN_SOURCE.test(source)) {
    return argument;
  }

  const constant = nameAtEndOf(source);
  return constant === null
    ? argument
    : withSecrets(argument, secretsUnder(constant, [argument.value]));
}
