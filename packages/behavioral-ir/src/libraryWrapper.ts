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
  HttpMetadata,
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

const LibraryMayAlsoSchema = z.object({
  /** Why it may, as part of a sentence. */
  because: z.string(),
  /** The statuses it may send. Absent when it may be any status a wrapper sends. */
  statuses: z.array(z.number().int()).optional(),
});

export const LibraryOutcomesSchema = z.object({
  refuses: z.array(LibraryRefusalReadSchema),
  /**
   * What it may send that `refuses` leaves out. Absent when that is all of
   * it. Summaries written before 0.43.0 have the reason alone.
   */
  mayAlso: z
    .union([
      LibraryMayAlsoSchema,
      z.string().transform((because): LibraryMayAlso => ({ because })),
    ])
    .optional(),
});

/** What a library's wrapper may send beside the requests it surely turns away. */
export type LibraryMayAlso = z.infer<typeof LibraryMayAlsoSchema>;

/** One way a library's wrapper turns a request away, with its arguments read. */
export type LibraryRefusalRead = z.infer<typeof LibraryRefusalReadSchema>;

/** What a library's wrapper sends in one place the code applies it. */
export type LibraryOutcomes = z.infer<typeof LibraryOutcomesSchema>;

/**
 * The summary a library's outcomes come to, or undefined for a reference
 * without any. Where the pack lists every status the wrapper may send,
 * nothing about it is unread, so the summary has no gap.
 */
export function librarySummaryOf({
  file,
  name,
  library,
  onlyInput,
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
    transitions: refuses.map((refusal) => refused(refusal, name, onlyInput)),
    gaps:
      mayAlso === undefined || mayAlso.statuses !== undefined
        ? []
        : [
            {
              type: "unreadOutcome",
              conditions: [],
              consequence: "unknown",
              description: mayAlso.because,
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
  refusedInput: string | undefined,
): Transition {
  const sent = typeof status === "number" ? String(status) : status.unread;
  const http: HttpMetadata = { refusedInput };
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
    ...(refusedInput === undefined ? {} : { metadata: { http } }),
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
