import type { ConstantText } from "@suss/values";

/** What a template, `+` and `String(x)` write for a value that isn't a string. */
export const javascriptConstantText: ConstantText = {
  null: "null",
  undefined: "undefined",
  true: "true",
  false: "false",
  number: (value) => String(value),
};

/** `["a", null].join("/")` is `a/`, so a list leaves a missing value empty. */
export const javascriptListText: ConstantText = {
  ...javascriptConstantText,
  null: "",
  undefined: "",
};
