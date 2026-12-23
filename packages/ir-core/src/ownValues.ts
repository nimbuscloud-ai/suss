/**
 * Reading and writing records whose keys come from source code or a
 * spec, such as the fields of a body or the names of environment
 * variables.
 *
 * Every object inherits members such as `constructor` and `toString`, so
 * `record["constructor"]` finds a function when the record has no such
 * key. And assigning to `record["__proto__"]` replaces the object's
 * prototype where it should add a key. A name out of somebody's code can
 * be any of these.
 */

/** The value under a key the record itself has, or undefined when it has none. */
export function ownValue<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Puts a value under a key, whatever the key is called. */
export function setOwnValue<T>(
  record: Record<string, T>,
  key: string,
  value: NoInfer<T>,
): void {
  if (key !== "__proto__") {
    record[key] = value;
    return;
  }
  Object.defineProperty(record, key, {
    value,
    configurable: true,
    enumerable: true,
    writable: true,
  });
}
