/**
 * Whether the function a framework runs in front of its routes can serve
 * a request that no route takes:
 *
 *   export function proxy(request: NextRequest) {
 *     return request.cookies.has("session")
 *       ? NextResponse.next()
 *       : new NextResponse(null, { status: 401 });
 *   }
 *
 * This one hands a request on or refuses it, so a call to a route the
 * app doesn't have fails either way.
 */

import {
  type BehavioralSummary,
  type Transition,
  type WrapperIndex,
  type WrapperReference,
  wrapperFor,
} from "@suss/behavioral-ir";

export type ServesInFront =
  | { readonly serves: "yes" }
  | { readonly serves: "no" }
  /** `why` is a clause for the reason a finding gives. */
  | { readonly serves: "maybe"; readonly why: string };

/** What one path of the function does with the request. */
type End = "serves" | "redirects" | "leaves" | "unread";

const WHY = {
  unread: "suss couldn't read everything it does",
  redirects: "it redirects some requests",
};

/**
 * What the functions do with a request between them. `rewriteCalls` are
 * the calls that hand the request on under another path, such as
 * `NextResponse.rewrite`, which can serve any path.
 */
export function servesInFront(
  functions: readonly WrapperReference[],
  summaries: WrapperIndex,
  rewriteCalls: readonly string[],
): ServesInFront {
  const ends = new Set(
    functions.flatMap((one) =>
      endsOf(wrapperFor(summaries, one), new Set(rewriteCalls)),
    ),
  );
  if (ends.has("serves")) {
    return { serves: "yes" };
  }
  const doubt = (["unread", "redirects"] as const).find((end) => ends.has(end));
  return doubt === undefined
    ? { serves: "no" }
    : { serves: "maybe", why: WHY[doubt] };
}

/**
 * Whether the function never hands a request on and serves some of them,
 * as `(req, res) => res.send("ok")` does. One that suss read only in part
 * may hand some on, so it doesn't count, and neither does one that
 * refuses every request, such as a page for a path that isn't there.
 */
export function servesItself(summary: BehavioralSummary): boolean {
  const ends = endsOf(summary, new Set());
  return (
    ends.includes("serves") &&
    !ends.includes("unread") &&
    summary.transitions.every(({ output }) => output.type !== "delegate")
  );
}

function endsOf(
  summary: BehavioralSummary | undefined,
  rewriteCalls: ReadonlySet<string>,
): End[] {
  if (summary === undefined) {
    return ["unread"];
  }
  const partUnread = summary.gaps.some(({ type }) => type !== "unhandledCase");
  return [
    ...summary.transitions.map((one) => endOf(one, rewriteCalls)),
    ...(partUnread ? ["unread" as const] : []),
  ];
}

function endOf(
  { output, confidence }: Transition,
  rewriteCalls: ReadonlySet<string>,
): End {
  if (confidence?.level === "low") {
    return "unread";
  }
  if (output.type === "response") {
    const status = output.statusCode;
    return status?.type === "literal" && typeof status.value === "number"
      ? endWithStatus(status.value)
      : "unread";
  }
  if (output.type === "delegate") {
    return rewriteCalls.has(output.to) ? "serves" : "leaves";
  }
  return output.type === "throw" ? "leaves" : "unread";
}

function endWithStatus(status: number): End {
  if (status >= 400) {
    return "leaves";
  }
  return status >= 300 ? "redirects" : "serves";
}
