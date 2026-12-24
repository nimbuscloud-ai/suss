import { crossApp } from "./crossApp.js";
import { requireToken } from "./guards.js";

crossApp.use(requireToken);
