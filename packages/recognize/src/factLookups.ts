/**
 * What an adapter that states every fact up front reads off its database
 * to build a fact source: the callee and the receiver of a call, where a
 * name came from, which types a value is declared as, and which call
 * encodes or decodes. The fact source of each such adapter asks these
 * the same way, so they are written once here.
 *
 * Each question goes through the shared resolution rules, and none of
 * them reads a node, so nothing here knows a language.
 */

import { withSecrets } from "@suss/behavioral-ir";
import { answersFor, askResolution, declaredTypesOf } from "@suss/resolution";
import {
  literalOf,
  normalizePieces,
  piecesOf,
  scalarOf,
  secretsIn,
  string as stringValue,
  textPiece,
} from "@suss/values";

import type { Database } from "@suss/datalog";
import type { EffectArg, Typed } from "@suss/extractor";
import type { Value } from "@suss/values";

/** One name a module exports, `*` for the module itself. */
export interface NameOrigin {
  readonly module: string;
  readonly name: string;
}

/** What one member read gives: the object it reads off and the member's name. */
export interface MemberReadOff {
  readonly object: string;
  readonly member: string;
}

/** The callee of the call at the key, or null when it is not one call. */
export function calleeKeyOf(db: Database, call: string): string | null {
  const [row, ...more] = db.lookup("call", 0, call);
  return row === undefined || more.length > 0 ? null : String(row[1]);
}

/** The one member read stated at the key, or null for none and for several. */
export function onlyMemberRead(
  db: Database,
  key: string,
): MemberReadOff | null {
  const [read, ...more] = db.lookup("readsProperty", 0, key);
  return read === undefined || more.length > 0
    ? null
    : { object: String(read[1]), member: String(read[2]) };
}

/** What a method call is made on, `s.client` in `s.client.Do(req)`, or null for a call with no receiver. */
export function receiverKeyOf(db: Database, call: string): string | null {
  const callee = calleeKeyOf(db, call);
  return callee === null ? null : (onlyMemberRead(db, callee)?.object ?? null);
}

/** The key of the argument a call passes at a position, or null. */
export function argumentKeyAt(
  db: Database,
  call: string,
  at: number,
): string | null {
  const row = db
    .lookup("callArg", 0, call)
    .find((one) => Number(one[1]) === at);
  return row === undefined ? null : String(row[2]);
}

/** Each module and exported name the value at the key came from. */
export function nameOriginsOf(db: Database, key: string): NameOrigin[] {
  askResolution(db, [key], "wantedNameOrigin");
  return db
    .lookup("wantedComesFrom", 0, key)
    .map((row) => ({ module: String(row[1]), name: String(row[2]) }));
}

/** Every call the anchor rules reach behind a value. */
export function anchorCallKeysOf(db: Database, key: string): string[] {
  askResolution(db, [key], "wantedAnchor");
  return db.lookup("wantedAnchorCall", 0, key).map((row) => String(row[1]));
}

/** The values a value comes to, less the types it is an instance of, which the rules reach to find its methods. */
export function valuesComingTo(db: Database, key: string): string[] {
  askResolution(db, [key], "wanted");
  return answersFor(db, "wantedComesTo", key).filter(
    (to) => db.lookup("instanceOf", 1, to).length === 0,
  );
}

/**
 * The types a value is declared as: its own `instanceOf` rows, and the
 * types the rules follow to it. The rules read a parameter through what
 * its callers pass, and give nothing when a caller's argument has no
 * type. In a language where a parameter states its type, that type is the
 * answer whatever a caller passes.
 */
export function typeKeysOf(db: Database, key: string): string[] {
  const found = new Set([
    ...typesStatedOf(db, key),
    ...declaredTypesOf(db, key),
  ]);
  if (found.size === 1) {
    return [...found];
  }

  askResolution(db, [key], "wanted");
  const stated = db
    .lookup("wantedRefersToParam", 0, key)
    .flatMap((row) => typesStatedOf(db, String(row[1])));
  return stated.length > 0 ? [...new Set(stated)] : [...found];
}

function typesStatedOf(db: Database, key: string): string[] {
  return db.lookup("instanceOf", 0, key).map((row) => String(row[1]));
}

/** Whether the value at the key is declared as one of the origin's types, or as any type of its modules when it lists none. */
export function isTypedAs(db: Database, key: string, origin: Typed): boolean {
  return typeKeysOf(db, key).some((type) =>
    nameOriginsOf(db, type).some(
      (found) =>
        origin.importedFrom.includes(found.module) &&
        (origin.named === undefined || origin.named.includes(found.name)),
    ),
  );
}

/** Whether the value at the key is declared as a type the module exports. */
export function isTypedFrom(
  db: Database,
  key: string,
  module: string,
): boolean {
  return typeKeysOf(db, key).some((type) =>
    nameOriginsOf(db, type).some((found) => found.module === module),
  );
}

/**
 * A function of a library that encodes or decodes the argument at
 * `argument`. A decoder that writes what it decoded into an argument says
 * which one in `fills`.
 */
export interface Codec {
  readonly module: string;
  readonly name: string;
  readonly argument: number;
  readonly codec: string;
  readonly fills?: number;
}

/** What one call of a codec in a table reads: the encoding, the argument it codes, and the argument a decoder fills, or null. */
export interface CodecRead {
  readonly codec: string;
  readonly value: string;
  readonly fills: string | null;
}

/** The codec a call of one of the functions is, and the argument it codes. */
export function codecCalled(
  db: Database,
  call: string,
  table: readonly Codec[],
): CodecRead | null {
  const callee = calleeKeyOf(db, call);
  if (callee === null) {
    return null;
  }
  for (const origin of nameOriginsOf(db, callee)) {
    const found = table.find(
      (one) => one.module === origin.module && one.name === origin.name,
    );
    const value =
      found === undefined ? null : argumentKeyAt(db, call, found.argument);
    if (found !== undefined && value !== null) {
      return {
        codec: found.codec,
        value,
        fills:
          found.fills === undefined
            ? null
            : argumentKeyAt(db, call, found.fills),
      };
    }
  }
  return null;
}

/** The codec and the argument it codes, which is what `encodedOf` and `decodedOf` say. */
export function codedBy(
  read: CodecRead | null,
): { codec: string; value: string } | null {
  return read === null ? null : { codec: read.codec, value: read.value };
}

/** A value as an effect argument when it settles to one string, number or boolean, or null. */
export function settledArg(value: Value): EffectArg | null {
  const text = literalOf(value);
  if (text !== null) {
    return withSecrets({ kind: "string", value: text }, secretsIn(value));
  }
  const scalar = scalarOf(value);
  if (typeof scalar === "number") {
    return { kind: "number", value: scalar };
  }
  return typeof scalar === "boolean"
    ? { kind: "boolean", value: scalar }
    : null;
}

/**
 * The value with each hole named in `bindings` read as the string it is
 * bound to, as a loop variable is when a route table walks the loop.
 */
export function withBindings(
  value: Value,
  bindings: ReadonlyMap<string, string>,
): Value {
  if (
    bindings.size === 0 ||
    (value.kind !== "hole" && value.kind !== "string")
  ) {
    return value;
  }
  return stringValue(
    normalizePieces(
      piecesOf(value).map((piece) => {
        const bound =
          piece.kind === "hole" ? bindings.get(piece.name) : undefined;
        return bound === undefined ? piece : textPiece([bound]);
      }),
    ),
  );
}

/**
 * The literal text on either side of each piece of a string the evaluator
 * did not settle, which is the form the SQL reader takes. Null for a
 * value that is not a string.
 */
export function literalParts(value: Value): string[] | null {
  if (value.kind !== "string") {
    return null;
  }
  const parts: string[] = [""];
  for (const piece of value.pieces) {
    const only = piece.kind === "text" ? piece.options : [];
    if (only.length === 1) {
      parts[parts.length - 1] += only[0] ?? "";
      continue;
    }
    parts.push("");
  }
  return parts;
}
