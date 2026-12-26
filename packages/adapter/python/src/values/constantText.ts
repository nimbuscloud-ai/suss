import { numberWithPoint } from "@suss/values";

import type { ConstantText } from "@suss/values";

/** What `str(x)` and `f"{x}"` write. A function that ends without a `return` gives `None`, which the engine has as undefined. */
export const pythonConstantText: ConstantText = {
  null: "None",
  undefined: "None",
  true: "True",
  false: "False",
  number: numberWithPoint,
};
