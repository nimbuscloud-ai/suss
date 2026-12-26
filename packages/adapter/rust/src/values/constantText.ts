import { asText, numberWithPoint, quoted } from "@suss/values";

import type { ConstantText, SpecLetters } from "@suss/values";

/** What `{}` writes. Rust has no missing value that `{}` takes: `None` and `()` don't compile there. */
export const rustConstantText: ConstantText = {
  null: null,
  undefined: null,
  true: "true",
  false: "false",
  number: (value) => String(value),
};

/** `{:?}` keeps the point of `1.0`, and `{}` leaves it out. */
const rustDebugText: ConstantText = {
  ...rustConstantText,
  number: numberWithPoint,
};

/** What `{:05}` and `{:?}` write. */
export const rustLetters: SpecLetters = {
  "": (value) => asText(value, rustConstantText),
  "?": (value) => quoted(value, '"', rustDebugText),
};
