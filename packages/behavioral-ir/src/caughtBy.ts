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

/**
 * Which classes the run didn't read may be under a class: one from any
 * library for one of the language's own classes, and one from the same
 * library for a library's class. A library is the root of a qualified
 * name, so classes that share a root count as one library.
 */
export const UnreadSubclassesSchema = z.discriminatedUnion("from", [
  z.object({ from: z.literal("anyLibrary") }),
  z.object({ from: z.literal("library"), library: z.string() }),
]);

/**
 * What composition reads to tell whether a class the run didn't read may
 * be under another. Composition takes these off every summary.
 */
export const ClassLibrariesSchema = z.object({
  /** Unset for a project class, which no unread class is under. */
  subclassesFrom: UnreadSubclassesSchema.optional(),
  /** The libraries of the unread classes among its ancestors, or its own when the run didn't read it. Unset when the run can't tell. */
  unreadFrom: z.array(z.string()).optional(),
});

/** What the run read of the classes one class inherits from. */
const ListedAncestrySchema = z.object({
  ancestors: z.array(z.string()),
  /** True when an ancestor is a class the run did not read. */
  incomplete: z.boolean().optional(),
  ...ClassLibrariesSchema.shape,
});

/** Which exceptions a handler catches, as far as the run read its classes. */
export const CaughtClassesSchema = z.object({
  /** The classes it lists, in the order they are tried. Absent means it catches anything. */
  catches: z.array(z.string()).optional(),
  /** True when a class the run did not read may inherit from one of `catches`. */
  mayCatchUnreadClasses: z.boolean().optional(),
  /** True when the run could not read some of the classes it lists. */
  mayCatchAny: z.boolean().optional(),
  /**
   * What each class in `catches` inherits from, so composition can tell
   * whether it is under the class of an error raised again, which may be
   * of any class under its own. A class missing here may be under any.
   */
  catchesAncestry: z.record(z.string(), ListedAncestrySchema).optional(),
});

/**
 * Set on what a raise raises when it may be of a class under its own, as
 * when the code raises again what a handler caught. `"read"` says only a
 * class the run read can be under it, as for an app's class, which a
 * gem's class can't inherit from. `"any"` says a class the run didn't
 * read can be too, as for Ruby's `StandardError`. Unset, the raise is of
 * exactly its class, as `raise NotFound` is.
 */
export const SubclassSchema = z.object({
  mayBeSubclass: z.enum(["read", "any"]).optional(),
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
  /** True when the clause passes the error on only by calling a function the caller passed in with it, `next(err)`, and never throws. */
  handsOn: z.literal(true).optional(),
});

/** One `try`, or a call that handles errors the same way, around a call or a raise. */
export const CaughtBySchema = z.object({
  /** In the order they are tried. */
  clauses: z.array(CatchClauseSchema),
  /** Whether the clauses see an error the code throws as it runs. Absent means they do. */
  thrown: z.enum(["may", "no"]).optional(),
  /** Why they may not see it, set only when `thrown` is "may" and the adapter can say. */
  reason: z.string().optional(),
  /** Whether they see the error a promise the call returns rejects with. Absent means they do. */
  rejected: z.enum(["may", "no"]).optional(),
});

/** One class an exception may be of, as far as the run read it. */
export const ExceptionClassSchema = z.object({
  exceptionType: z.string(),
  exceptionAncestors: z.array(z.string()).optional(),
  /** True when an ancestor is a class the run did not read. */
  ancestryIncomplete: z.boolean().optional(),
  ...SubclassSchema.shape,
  ...ClassLibrariesSchema.shape,
});

/**
 * The class of what a transition raises: for a response the raise sends,
 * and for a throw whose class the adapter read.
 */
export const RaisedClassSchema = ExceptionClassSchema.extend({
  /**
   * Other classes the raise may be of instead, as Werkzeug's `abort(code)`
   * raises whichever class it has for the status. A handler surely
   * catches the raise only when it catches every one of them.
   */
  orClasses: z.array(ExceptionClassSchema).optional(),
  /** The statuses the raised value sets, by field, `{ status: 404 }`, as far as the run read them. */
  statusFields: z.record(z.string(), z.number().int()).optional(),
  /** The fields the raised value may set to a value the run didn't read, with "*" for any field. */
  statusUnread: z.array(z.string()).optional(),
});

/**
 * One path through an error handler, with what it asks of the error the
 * framework handed it. Composition puts a raise through the paths whose
 * tests its class passes.
 */
export const HandedErrorSchema = z.object({
  tests: z.array(ClassTestSchema),
  /**
   * The fields of the error the path sends as its status, the first one
   * that is set: `["status", "statusCode"]` for
   * `res.status(err.status || err.statusCode || 500)`.
   */
  statusFrom: z.array(z.string()).optional(),
  /** The status the path sends when none of them is set, 500 there. */
  fallbackStatus: z.number().int().optional(),
});

export type UnreadSubclasses = z.infer<typeof UnreadSubclassesSchema>;
export type ClassLibraries = z.infer<typeof ClassLibrariesSchema>;
export type CaughtClasses = z.infer<typeof CaughtClassesSchema>;
export type ClassTest = z.infer<typeof ClassTestSchema>;
export type RaisedAgain = z.infer<typeof RaisedAgainSchema>;
export type CatchClause = z.infer<typeof CatchClauseSchema>;
export type CaughtBy = z.infer<typeof CaughtBySchema>;
export type ExceptionClass = z.infer<typeof ExceptionClassSchema>;
export type RaisedClass = z.infer<typeof RaisedClassSchema>;
export type HandedError = z.infer<typeof HandedErrorSchema>;
