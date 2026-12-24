/**
 * What a library's own wrapper sends, as a reference to one records it.
 *
 * suss has no source for `basicAuth(...)` or `ParseIntPipe`, so a pack
 * lists the requests each one turns away. The adapter reads what the code
 * passes it and puts the result on the reference. `librarySummaryOf`
 * writes that out as the summary the run doesn't have, so composition and
 * the checker read a library's wrapper as they read a project's.
 */

import { z } from "zod";

import { RaisedClassSchema } from "./caughtBy.js";

import type {
  BehavioralSummary,
  Transition,
  WrapperReference,
} from "./index.js";

const LibraryRefusalReadSchema = z.object({
  /** The request it turns away, which becomes the condition on the outcome. */
  when: z.string(),
  /** The status it sends, or the source text of one suss couldn't read. */
  status: z.union([z.number().int(), z.object({ unread: z.string() })]),
  /** The exception it throws. Absent for one that writes the response itself. */
  raised: RaisedClassSchema.optional(),
  /** Why it may not send this, which makes the outcome low confidence. */
  doubt: z.string().optional(),
});

export const LibraryOutcomesSchema = z.object({
  refuses: z.array(LibraryRefusalReadSchema),
  /** Why it may send something else too. Absent when `refuses` is all of it. */
  mayAlso: z.string().optional(),
});

/** One way a library's wrapper turns a request away, with its arguments read. */
export type LibraryRefusalRead = z.infer<typeof LibraryRefusalReadSchema>;

/** What a library's wrapper sends in one place the code applies it. */
export type LibraryOutcomes = z.infer<typeof LibraryOutcomesSchema>;

/** The summary a library's outcomes come to, or undefined for a reference without any. */
export function librarySummaryOf({
  file,
  name,
  library,
}: WrapperReference): BehavioralSummary | undefined {
  if (library === undefined) {
    return undefined;
  }
  const { refuses, mayAlso } = library;
  return {
    kind: "middleware",
    location: { file, range: NOWHERE, exportName: null },
    identity: { name, exportPath: null, boundaryBinding: null },
    inputs: [],
    transitions: refuses.map((refusal) => refused(refusal, name)),
    gaps:
      mayAlso === undefined
        ? []
        : [
            {
              type: "unreadOutcome",
              conditions: [],
              consequence: "unknown",
              description: mayAlso,
            },
          ],
    confidence: { source: "declared", level: "high" },
  };
}

/** The library's code has no lines in the project. */
const NOWHERE = { start: 0, end: 0 };

function refused(
  { when, status, raised, doubt }: LibraryRefusalRead,
  name: string,
): Transition {
  const sent = typeof status === "number" ? String(status) : status.unread;
  return {
    id: `${name}:response:${sent}:${when}`,
    conditions: [
      { type: "opaque", sourceText: when, reason: "externalFunction" },
    ],
    output: {
      type: "response",
      statusCode:
        typeof status === "number"
          ? { type: "literal", value: status }
          : { type: "unresolved", sourceText: status.unread },
      body: null,
      headers: {},
    },
    effects: [],
    location: NOWHERE,
    isDefault: false,
    ...(raised === undefined ? {} : { raised }),
    ...(doubt === undefined
      ? {}
      : {
          confidence: {
            source: "inferred_static",
            level: "low",
            reason: doubt,
          },
        }),
  };
}
