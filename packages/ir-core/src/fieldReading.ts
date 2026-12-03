/**
 * What a value says for one of its fields, for a reader that has to know
 * whether the field may be left out or set to something suss didn't
 * read. A request's method is one: the library sends its default only
 * when the options leave the method out, and an options object suss
 * read in part says neither. The value engine gives one and a pack's
 * rules read it, so the type lives below both.
 *
 * `read` gives every text the field can be, and whether a run can leave
 * it out. A field no run sets has no texts and may be left out. `unread`
 * is a field that may be something suss didn't read, such as one set by
 * a spread suss couldn't follow or one of an object a library was handed
 * before the call.
 */
export type FieldReading =
  | {
      readonly kind: "read";
      readonly texts: readonly string[];
      readonly orAbsent: boolean;
      /**
       * Something written after the field that suss couldn't read may
       * replace it, as `...options` may in `{ method: "GET", ...options }`.
       * The texts are still the likeliest, and a reader that uses them
       * says it is less sure.
       */
      readonly mayBeReplaced?: true;
    }
  | { readonly kind: "unread" };
