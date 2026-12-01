/**
 * Whether a Cargo version requirement admits a version, by the rules in
 * the Cargo book: a caret when it's left out, `=`, `~`, `>`, `>=`,
 * `<` and `<=`, wildcards, and several requirements joined by commas.
 *
 * npm's rules differ in ways that matter here (a bare `1.2.3` is exact to
 * npm and a caret to Cargo), so an npm semver library cannot answer this.
 */

interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** The dot-separated parts after `-`, empty for a release. */
  readonly pre: readonly string[];
}

type Operator = "=" | ">" | ">=" | "<" | "<=" | "~" | "^";

/** One requirement between commas. A part left out, or written `*`, is null. */
interface Comparator {
  readonly operator: Operator;
  readonly major: number;
  readonly minor: number | null;
  readonly patch: number | null;
  readonly pre: readonly string[];
}

const NUMBER = "(?:0|[1-9][0-9]*)";
const PARTS = "[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*";

const VERSION = new RegExp(
  `^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})(?:-(${PARTS}))?(?:\\+${PARTS})?$`,
);

const COMPARATOR = new RegExp(
  `^(=|>=|>|<=|<|~|\\^)? *(${NUMBER})` +
    `(?:\\.(?:[*xX](?:\\.[*xX])?|(${NUMBER})` +
    `(?:\\.(?:[*xX]|(${NUMBER})(?:-(${PARTS}))?(?:\\+${PARTS})?))?))?$`,
);

/** A requirement Cargo would reject doesn't admit any version. */
export function requirementAdmits(
  requirement: string,
  version: string,
): boolean {
  const comparators = comparatorsOf(requirement);
  const candidate = versionOf(version);
  if (comparators === null || candidate === null) {
    return false;
  }

  if (!comparators.every((one) => OPERATORS[one.operator](one, candidate))) {
    return false;
  }
  return (
    candidate.pre.length === 0 ||
    comparators.some((one) => asksForPreRelease(one, candidate))
  );
}

/** `*` alone has no comparators. Null when Cargo would reject the requirement. */
function comparatorsOf(requirement: string): Comparator[] | null {
  const written = trimSpaces(requirement);
  if (/^[*xX]$/.test(written)) {
    return [];
  }

  const comparators = written
    .split(",")
    .map((part) => comparatorOf(trimSpaces(part)));
  return comparators.every((one): one is Comparator => one !== null)
    ? comparators
    : null;
}

function trimSpaces(text: string): string {
  return text.replace(/^ +| +$/g, "");
}

function comparatorOf(text: string): Comparator | null {
  const match = COMPARATOR.exec(text);
  if (match === null) {
    return null;
  }

  const [, operator, major, minor, patch, pre] = match;
  const hasWildcard = /\.[*xX]/.test(text);
  return {
    operator: (operator ?? (hasWildcard ? "=" : "^")) as Operator,
    major: Number(major),
    minor: minor === undefined ? null : Number(minor),
    patch: patch === undefined ? null : Number(patch),
    pre: pre === undefined ? [] : pre.split("."),
  };
}

function versionOf(text: string): Version | null {
  const match = VERSION.exec(text);
  if (match === null) {
    return null;
  }

  const [, major, minor, patch, pre] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    pre: pre === undefined ? [] : pre.split("."),
  };
}

/** A pre-release is admitted only by a requirement that writes a pre-release of the same version. */
function asksForPreRelease(comparator: Comparator, version: Version): boolean {
  return (
    comparator.pre.length > 0 &&
    comparator.major === version.major &&
    comparator.minor === version.minor &&
    comparator.patch === version.patch
  );
}

/** The version against the parts the requirement writes. Parts it leaves out are equal. */
function compare(version: Version, comparator: Comparator): number {
  const { minor, patch } = comparator;
  const numbers = [
    version.major - comparator.major,
    minor === null ? 0 : version.minor - minor,
    patch === null ? 0 : version.patch - patch,
  ];
  const first = numbers.find((difference) => difference !== 0);
  if (first !== undefined) {
    return first;
  }
  return patch === null ? 0 : comparePre(version.pre, comparator.pre);
}

/** A release comes after its pre-releases. Numbers come before words, and fewer parts before more. */
function comparePre(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) {
    return right.length - left.length;
  }

  for (const [index, part] of left.entries()) {
    const other = right[index];
    if (other === undefined) {
      return 1;
    }

    const difference = comparePart(part, other);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
}

function comparePart(left: string, right: string): number {
  const leftIsNumber = /^[0-9]+$/.test(left);
  const rightIsNumber = /^[0-9]+$/.test(right);
  if (leftIsNumber && rightIsNumber) {
    return Number(left) - Number(right);
  }

  if (leftIsNumber !== rightIsNumber) {
    return leftIsNumber ? -1 : 1;
  }

  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/** The leftmost part that is not zero has to stay the same, or the last part written when all are zero. */
function inCaretRange(comparator: Comparator, version: Version): boolean {
  const { major, minor, patch } = comparator;
  if (version.major !== major) {
    return false;
  }

  if (major > 0 || minor === null) {
    return true;
  }

  if (version.minor !== minor) {
    return false;
  }
  return minor > 0 || patch === null || version.patch === patch;
}

function inTildeRange(comparator: Comparator, version: Version): boolean {
  return (
    version.major === comparator.major &&
    (comparator.minor === null || version.minor === comparator.minor)
  );
}

const OPERATORS: Readonly<
  Record<Operator, (comparator: Comparator, version: Version) => boolean>
> = {
  "=": (comparator, version) => compare(version, comparator) === 0,
  ">": (comparator, version) => compare(version, comparator) > 0,
  ">=": (comparator, version) => compare(version, comparator) >= 0,
  "<": (comparator, version) => compare(version, comparator) < 0,
  "<=": (comparator, version) => compare(version, comparator) <= 0,
  "~": (comparator, version) =>
    inTildeRange(comparator, version) && compare(version, comparator) >= 0,
  "^": (comparator, version) =>
    inCaretRange(comparator, version) && compare(version, comparator) >= 0,
};
