import type { ConstantText } from "@suss/values";

/** What `{}` writes. Rust has no missing value that `{}` takes: `None` and `()` don't compile there. */
export const rustConstantText: ConstantText = {
  null: null,
  undefined: null,
  true: "true",
  false: "false",
  number: (value) => String(value),
};
