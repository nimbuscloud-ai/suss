import { crossRouter } from "./crossRouter.js";
import { requireToken } from "./guards.js";

crossRouter.use(requireToken);
