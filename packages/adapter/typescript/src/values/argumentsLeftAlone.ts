/**
 * Whether a call the value engine can't follow only reads what it is
 * given, so the engine keeps what each argument contains after it. The
 * language's `Object.freeze` does. So does a call one of the run's packs
 * declares as leaving its arguments alone: a request method, asked of
 * the pack's own recognizer and matched the way discovery matches it, or
 * a function the pack's words list, such as the setter `useState`
 * returns.
 */

import { Node } from "ts-morph";

import { leftAloneBy } from "@suss/recognize";
import { GLOBAL_MODULE } from "@suss/resolution";

import { globalNameOf } from "../facts/extract.js";
import { LANGUAGE_CALLS_LEAVING_ARGUMENTS_ALONE } from "../facts/languageWords.js";
import { createAnswersPerRun } from "../readOnce.js";
import { deferredCallOps } from "../resolve/deferredCallOps.js";
import { peelValue } from "../walk/unwrap.js";

import type { CallLeavingArgumentsAlone } from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";

const answers = createAnswersPerRun<Node, boolean>();

export function leavesArgumentsAlone(
  call: Node,
  store: ResolutionStore | undefined,
): boolean {
  if (!Node.isCallExpression(call)) {
    return false;
  }

  const callee = peelValue(call.getExpression());
  const global = globalNameOf(callee);
  if (global !== null && LANGUAGE_CALLS_LEAVING_ARGUMENTS_ALONE.has(global)) {
    return true;
  }

  if (
    store === undefined ||
    (store.argumentsLeftAloneBy.length === 0 &&
      store.callsLeavingArgumentsAlone.length === 0)
  ) {
    return false;
  }

  const method = Node.isPropertyAccessExpression(callee)
    ? callee.getName()
    : null;
  return answers.of(
    store,
    call,
    () =>
      listedInWords(callee, store) ||
      leftAloneBy(store.argumentsLeftAloneBy, call, method, () =>
        deferredCallOps(call, {
          resolution: store,
          originatesFrom: (value, module) =>
            store.originatesFrom(value, module),
        }),
      ),
  );
}

function listedInWords(callee: Node, store: ResolutionStore): boolean {
  return store.callsLeavingArgumentsAlone.some((word) => {
    const exported =
      word.returnedAt === undefined
        ? callee
        : calleeReturning(callee, word.returnedAt);
    return exported !== null && isExport(exported, word, store);
  });
}

function isExport(
  value: Node,
  word: CallLeavingArgumentsAlone,
  store: ResolutionStore,
): boolean {
  if (word.module === GLOBAL_MODULE) {
    return globalNameOf(value) === word.name;
  }

  return store.importedAsOf(value, [word.module]).includes(word.name);
}

/**
 * The callee of the call whose result a name takes the element at
 * `index` of, as `const [rows, setRows] = useState()` gives `setRows`
 * element 1.
 */
function calleeReturning(name: Node, index: number): Node | null {
  if (!Node.isIdentifier(name)) {
    return null;
  }

  const [element] = name.getSymbol()?.getDeclarations() ?? [];
  const pattern = element?.getParent();
  if (
    !Node.isBindingElement(element) ||
    !Node.isArrayBindingPattern(pattern) ||
    pattern.getElements().indexOf(element) !== index
  ) {
    return null;
  }

  const declaration = pattern.getParent();
  const written = Node.isVariableDeclaration(declaration)
    ? declaration.getInitializer()
    : undefined;
  const made = written === undefined ? undefined : peelValue(written);
  return Node.isCallExpression(made) ? peelValue(made.getExpression()) : null;
}
