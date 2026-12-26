import type { ConstantText } from "@suss/values";

/** What `%v` writes for a value that isn't a string. */
export const goConstantText: ConstantText = {
  null: "<nil>",
  undefined: null,
  true: "true",
  false: "false",
  number: (value) => String(value),
};
