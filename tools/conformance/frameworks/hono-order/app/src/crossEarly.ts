import { crossApp } from "./crossApp.js";

crossApp.get("/early", (c) => c.json({ cross: "early" }));
