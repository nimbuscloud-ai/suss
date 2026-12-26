import { asText, quoted } from "@suss/values";

import type { ConstantText, SpecLetters } from "@suss/values";

/** What `{}` writes. Rust has no missing value that `{}` takes: `None` and `()` don't compile there. */
export const rustConstantText: ConstantText = {
  null: null,
  undefined: null,
  true: "true",
  false: "false",
  number: (value) => String(value),
};

/** What `{:05}` and `{:?}` write. */
export const rustLetters: SpecLetters = {
  "": (value) => asText(value, rustConstantText),
  "?": (value) => quoted(value, '"', rustConstantText),
};
