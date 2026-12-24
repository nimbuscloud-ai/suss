import { crossRouter } from "./cross-router.js";
import { requireToken } from "./guards.js";

crossRouter.use(requireToken);
