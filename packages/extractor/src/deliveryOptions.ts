/**
 * What a client call does with a redirect, or with a refused request,
 * once the adapter has read the value the call gives the pack's option
 * for it. Each adapter reads the value in its own language, and all of
 * them decide the same way.
 */

import type {
  FailureDelivery,
  FailureOption,
  RedirectDelivery,
  RedirectOption,
} from "./framework.js";

/** `"response"` when the value is one that hands the 3xx back, and `"followed"` otherwise. */
export function redirectDeliveryWhenSet(
  option: RedirectOption,
  value: string | number | boolean,
): RedirectDelivery {
  return option.handsBack.includes(value) ? "response" : "followed";
}

/** `"exception"` when the value is one that makes the client throw, `"response"` when it hands failures back, and `"either"` otherwise. */
export function failureDeliveryWhenSet(
  option: FailureOption,
  value: string | number | boolean,
): FailureDelivery {
  if ("handsBackWhenSet" in option) {
    return value === false ? "response" : "either";
  }
  return option.throwsOn.includes(value) ? "exception" : "response";
}
