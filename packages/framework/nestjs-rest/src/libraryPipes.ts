/**
 * What the pipes `@nestjs/common` exports send for a value they turn
 * away, from the published source of each major the range covers.
 *
 * They share two options. `errorHttpStatusCode` picks another status, and
 * `exceptionFactory` makes the exception, which may have any status.
 */

import { NEST_EXCEPTIONS } from "./httpStatus.js";

import type { LibraryRefusal, LibraryWrapper } from "@suss/extractor";

const MODULE = "@nestjs/common";
const VERSIONS = { library: MODULE, versions: ">=8.0.0 <13.0.0" };

/** The exception Nest makes for each status a pipe can be given. */
const RAISES: Record<number, string[]> = Object.fromEntries(
  Object.entries(NEST_EXCEPTIONS.codes).map(([name, status]) => [
    status,
    [`${MODULE}.${name}`, `${MODULE}.HttpException`, "globalThis.Error"],
  ]),
);

interface PipeForm {
  /** Which argument has its options, counted from 0. */
  options?: number;
  /** Refuses only with one of its options, or not with another. */
  only?: Pick<LibraryRefusal, "onlyWith" | "offWith">;
}

function refusal(
  when: string,
  { options = 0, only = {} }: PipeForm = {},
): LibraryRefusal {
  return {
    when,
    status: 400,
    statusFrom: { at: options, property: ["errorHttpStatusCode"] },
    replacedBy: [{ at: options, property: ["exceptionFactory"] }],
    raises: RAISES,
    statusFields: ["status"],
    ...only,
  };
}

function pipe(name: string, ...refuses: LibraryRefusal[]): LibraryWrapper {
  return { module: MODULE, name, versions: VERSIONS, refuses };
}

const MISSING_FILE = refusal("the uploaded file is missing", {
  only: {
    offWith: { argument: { at: 0, property: ["fileIsRequired"] }, is: false },
  },
});
const INVALID_FILE = "the uploaded file fails a validator";

export const NEST_PIPES: readonly LibraryWrapper[] = [
  pipe("ParseIntPipe", refusal("a value in the request isn't an integer")),
  pipe("ParseFloatPipe", refusal("a value in the request isn't a number")),
  pipe("ParseBoolPipe", refusal("a value in the request isn't true or false")),
  pipe("ParseUUIDPipe", refusal("a value in the request isn't a UUID")),
  pipe("ParseDatePipe", refusal("a value in the request isn't a date")),
  pipe(
    "ParseEnumPipe",
    refusal("a value in the request isn't one of the enum's", { options: 1 }),
  ),
  pipe(
    "ParseArrayPipe",
    refusal(
      "a value in the request isn't a list, or one of its items is wrong",
    ),
  ),
  pipe(
    "ParseFilePipe",
    MISSING_FILE,
    refusal(INVALID_FILE, {
      only: { onlyWith: { argument: { at: 0, property: ["validators"] } } },
    }),
  ),
  // `new ParseFilePipeBuilder().addMaxSizeValidator({ maxSize }).build()`
  {
    ...pipe("ParseFilePipeBuilder", MISSING_FILE, refusal(INVALID_FILE)),
    method: "build",
  },
  pipe(
    "ValidationPipe",
    refusal("a value in the request fails its class's validation rules"),
  ),
  // It fills in a value that is missing and lets every other one through.
  pipe("DefaultValuePipe"),
];
