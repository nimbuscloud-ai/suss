import express from "express";

import { crossRouter } from "./cross-index.js";
import { registerPart1Handlers } from "./part1-handlers.js";
import { registerPart1Routers } from "./part1-routers.js";
import { registerPart2 } from "./part2-registrations.js";

export const app = express();

registerPart1Routers(app);
registerPart1Handlers(app);
registerPart2(app);
app.use("/cross-file", crossRouter);
