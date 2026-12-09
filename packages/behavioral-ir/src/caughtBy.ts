/**
 * The handlers written around a call or a raise, and the class a raise
 * raises.
 *
 * An adapter records them while it reads the code and composition takes
 * them off again, so they are in the extraction cache and never in a
 * summary file. Composition needs them because what a helper raises can
 * come from another file, read in another run.
 */

import { z } from "zod";

/** Which exceptions a handler catches, as far as the run read its classes. */
export const CaughtClassesSchema = z.object({
  /** The classes it lists, in the order they are tried. Absent means it catches anything. */
  catches: z.array(z.string()).optional(),
  /** True when a class the run did not read may inherit from one of `catches`. */
  mayCatchUnreadClasses: z.boolean().optional(),
  /** True when the run could not read some of the classes it lists. */
  mayCatchAny: z.boolean().optional(),
});

/** One test a handler makes on the class of what it caught, and the side of it a path is on. */
const ClassTestSchema = CaughtClassesSchema.extend({ matches: z.boolean() });

/** One path through a handler that raises what it caught again. */
const RaisedAgainSchema = z.object({
  tests: z.array(ClassTestSchema),
  /** Set when the path is also under a condition that is not a class test. */
  conditional: z.literal(true).optional(),
});

/** One handler: an `except`, `rescue` or `catch`, or a call that handles an error the same way. */
const CatchClauseSchema = CaughtClassesSchema.extend({
  /** The paths that raise the error again, or true when every path does. */
  raisesAgain: z
    .union([z.literal(true), z.array(RaisedAgainSchema)])
    .optional(),
});

/** One `try`, or a call that handles errors the same way, around a call or a raise. */
export const CaughtBySchema = z.object({
  /** In the order they are tried. */
  clauses: z.array(CatchClauseSchema),
  /** Whether the clauses see an error the code throws as it runs. Absent means they do. */
  thrown: z.enum(["may", "no"]).optional(),
  /** Whether they see the error a promise the call returns rejects with. Absent means they do. */
  rejected: z.enum(["may", "no"]).optional(),
});

/** The class of what a transition raises, for one whose output is the response the raise sends. */
export const RaisedClassSchema = z.object({
  exceptionType: z.string(),
  exceptionAncestors: z.array(z.string()).optional(),
  /** True when an ancestor is a class the run did not read. */
  ancestryIncomplete: z.boolean().optional(),
});

export type CaughtClasses = z.infer<typeof CaughtClassesSchema>;
export type ClassTest = z.infer<typeof ClassTestSchema>;
export type RaisedAgain = z.infer<typeof RaisedAgainSchema>;
export type CatchClause = z.infer<typeof CatchClauseSchema>;
export type CaughtBy = z.infer<typeof CaughtBySchema>;
export type RaisedClass = z.infer<typeof RaisedClassSchema>;
