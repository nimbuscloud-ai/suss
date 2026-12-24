import express from "express";

import { crossRouter } from "./crossIndex.js";
import { registerHandlerValues } from "./handlerValues.js";
import { registerOrderCases } from "./registrationOrder.js";
import { registerRouterVariables } from "./routerVariables.js";

export const app = express();

registerRouterVariables(app);
registerHandlerValues(app);
registerOrderCases(app);
app.use("/cross-file", crossRouter);
