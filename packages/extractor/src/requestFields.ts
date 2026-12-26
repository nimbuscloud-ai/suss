/**
 * The fields a client's summary takes from the request its call makes:
 * how the client gets a redirect and a refused request back, and whether
 * part of the URL or the method may be other than what suss read.
 */

import type { RequestClaim } from "./framework.js";
import type { RawCodeStructure } from "./index.js";

export type RequestFields = Pick<
  RawCodeStructure,
  | "redirectDelivery"
  | "failureDelivery"
  | "urlPartUnread"
  | "unreadPathParts"
  | "methodMayBeReplaced"
>;

export function requestFieldsOf(claim: RequestClaim): RequestFields {
  return {
    ...(claim.redirectDelivery === undefined
      ? {}
      : { redirectDelivery: claim.redirectDelivery }),
    ...(claim.failureDelivery === undefined
      ? {}
      : { failureDelivery: claim.failureDelivery }),
    ...(claim.urlPartUnread === true ? { urlPartUnread: true } : {}),
    ...(claim.unreadPathParts === undefined
      ? {}
      : { unreadPathParts: claim.unreadPathParts }),
    ...(claim.methodMayBeReplaced === true
      ? { methodMayBeReplaced: true }
      : {}),
  };
}
