import { isSecretName, nameAtEndOf } from "@suss/behavioral-ir";

import type { EffectArg } from "./index.js";

/** `API_KEY`, `settings.API_KEY` or `Settings::API_KEY`, and no literal such as `"key"` or `:key`. */
const NAME_IN_SOURCE = /^[\w$@][\w$.:@]*$/;

/**
 * The argument, with the constant's name beside the text it was read from
 * when that's the name of a secret. An adapter puts the constant's value
 * where the source has only its name, and the value alone doesn't say that
 * it's a password.
 */
export function readFromConstant(
  argument: EffectArg,
  source: string,
): EffectArg {
  if (argument?.kind !== "string" || !NAME_IN_SOURCE.test(source)) {
    return argument;
  }

  const constant = nameAtEndOf(source);
  return constant !== null && isSecretName(constant)
    ? { ...argument, constant }
    : argument;
}
