/**
 * summaryDifference.mjs: which units two lists of summaries disagree on, and
 * in which fields.
 *
 * `suss inspect --diff` describes a change in behavior and leaves out the
 * fields that don't change any. A run that reuses the cache has to write
 * every byte a full run writes, so here each field counts.
 */

const VALUE_SHOWN = 90;

const absent = Symbol("absent");

/**
 * The units that differ, in the order `left` lists them, then those only in
 * `right`. A unit in one list has `onlyIn` instead of `fields`.
 */
export function differingUnits(left, right) {
  const others = byId(right);
  const units = [];
  for (const [unit, summary] of byId(left)) {
    const other = others.get(unit);
    others.delete(unit);
    if (other === undefined) {
      units.push({ unit, onlyIn: "left" });
      continue;
    }

    const fields = differingFields(summary, other);
    if (fields.length > 0) {
      units.push({ unit, fields });
    }
  }
  return [
    ...units,
    ...[...others.keys()].map((unit) => ({ unit, onlyIn: "right" })),
  ];
}

function byId(summaries) {
  return new Map(summaries.map((one) => [one.identity.id, one]));
}

/**
 * The deepest fields that differ, each with both values as short text. Two
 * arrays of different lengths are one field, since comparing them entry by
 * entry would list everything after the entry that was added.
 */
function differingFields(left, right, field = "") {
  if (left === right) {
    return [];
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      return [{ field, left: entries(left), right: entries(right) }];
    }
    return left.flatMap((value, i) =>
      differingFields(value, right[i], `${field}[${i}]`),
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    return [...keys].flatMap((key) =>
      differingFields(
        key in left ? left[key] : absent,
        key in right ? right[key] : absent,
        field === "" ? key : `${field}.${key}`,
      ),
    );
  }
  return [{ field, left: shown(left), right: shown(right) }];
}

function isRecord(value) {
  return (
    value !== null &&
    value !== absent &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function entries(list) {
  return list.length === 1 ? "1 entry" : `${list.length} entries`;
}

function shown(value) {
  if (value === absent) {
    return "nothing";
  }
  const text = JSON.stringify(value);
  return text.length > VALUE_SHOWN ? `${text.slice(0, VALUE_SHOWN)}...` : text;
}
