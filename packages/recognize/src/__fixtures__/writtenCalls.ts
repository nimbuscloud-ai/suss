/** Calls, functions and values as a small program writes them, for the tests of the readers that follow a value back through calls. */

import type { CallOps, ValueOps } from "@suss/extractor";

/** A function, with what it returns. */
export function fn(site: string, ...returns: ValueOps[]): ValueOps {
  return { site: () => site, returns: () => returns } as unknown as ValueOps;
}

interface Written {
  readonly runs?: ValueOps | null | undefined;
  readonly in?: ValueOps;
  readonly on?: ValueOps;
  readonly args?: readonly ValueOps[];
}

/** A call to a function outside the project, unless it says which it runs. */
export function call(site: string, written: Written = {}): CallOps {
  const { runs = null, on = null, args = [] } = written;
  return {
    site: () => site,
    functionCalled: () => runs,
    enclosingBody: () => written.in ?? null,
    receiverValue: () => on,
    valueAt: (at: number) => args[at] ?? null,
  } as unknown as CallOps;
}

/** A name set to a call. */
export function madeBy(made: CallOps): ValueOps {
  return { asCall: () => made } as unknown as ValueOps;
}

/** A name set to each of several calls. A call made on the name itself can be added to the list afterwards. */
export function madeByEach(made: readonly CallOps[]): ValueOps {
  return { asCall: () => null, asCalls: () => made } as unknown as ValueOps;
}

export function parameterOf(of: () => ValueOps, at: number): ValueOps {
  return {
    parameterAt: (one: ValueOps) =>
      one.site?.() === of().site?.() ? at : null,
  } as unknown as ValueOps;
}

export function receiverOf(of: () => ValueOps): ValueOps {
  return {
    isReceiverOf: (one: ValueOps) => one.site?.() === of().site?.(),
  } as unknown as ValueOps;
}
