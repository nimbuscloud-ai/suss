import { numberWithPoint } from "@suss/values";

import type { ConstantText } from "@suss/values";

/** What `x.to_s` and `"#{x}"` write, so `nil` leaves nothing. */
export const rubyConstantText: ConstantText = {
  null: "",
  undefined: "",
  true: "true",
  false: "false",
  number: numberWithPoint,
};
