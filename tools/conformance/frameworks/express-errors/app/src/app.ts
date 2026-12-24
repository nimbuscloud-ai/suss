import express from "express";

import {
  again,
  baseFirst,
  guarded,
  passesOn,
  reads,
  shop,
  stock,
  subclassFirst,
  writes,
} from "./handled.js";
import { passedOn } from "./passedOn.js";
import { raised } from "./raised.js";
import { statuses } from "./statuses.js";

export const app = express();

app.use("/statuses", statuses);
app.use("/passed-on", passedOn);
app.use("/raised", raised);
app.use("/base-first", baseFirst);
app.use("/subclass-first", subclassFirst);
app.use("/passes-on", passesOn);
app.use("/again", again);
app.use("/reads", reads);
app.use("/writes", writes);
app.use("/guarded", guarded);
app.use("/shop", shop);
app.use("/stock", stock);
