import {
  nameAtEndOf,
  returnsSecret,
  secretsUnder,
  withSecrets,
} from "@suss/behavioral-ir";

import type { Output, TypeShape } from "@suss/behavioral-ir";

/**
 * What a function returns. For a function such as `apiKey` that is the
 * secret itself, and a text in the output says so. Its callers get the
 * same from the evaluator, which knows the function by its name too.
 */
export function returnedBy(functionName: string, output: Output): Output {
  if (output.type !== "return" || output.value === null) {
    return output;
  }

  const name = nameAtEndOf(functionName);
  return name === null || !returnsSecret(name)
    ? output
    : { ...output, value: textsUnder(name, output.value) };
}

function textsUnder(name: string, shape: TypeShape): TypeShape {
  if (shape.type === "union") {
    const variants = shape.variants.map((one) => textsUnder(name, one));
    return { ...shape, variants };
  }

  return shape.type === "literal" && typeof shape.value === "string"
    ? withSecrets(shape, secretsUnder(name, [shape.value]))
    : shape;
}
