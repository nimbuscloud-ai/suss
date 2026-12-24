import { crossApp } from "./cross-app.js";
import { requireToken } from "./guards.js";

crossApp.use("*", requireToken);
