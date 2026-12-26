/**
 * wrapperFactory.ts, what a wrapper written as a factory call goes by.
 *
 * `app.use(requireCaller(config))` and `router.post("/", validate(schema),
 * handler)` both register the function a factory returned. The app-level
 * index and the route chain read the same call, so what it is called
 * lives here for both.
 */

import { Node } from "ts-morph";

import { factKeyOf } from "../facts/extract.js";

/** The factory a wrapper argument calls, `requireCaller` for `requireCaller(config)`. */
export function factoryNameOf(targetArg: Node): string | undefined {
  const written = factKeyOf(targetArg);
  if (!Node.isCallExpression(written)) {
    return undefined;
  }
  const callee = written.getExpression();
  if (Node.isIdentifier(callee)) {
    return callee.getText();
  }
  if (Node.isPropertyAccessExpression(callee)) {
    return callee.getName();
  }
  return undefined;
}
