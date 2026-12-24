import { crossApp } from "./cross-app.js";

crossApp.get("/early", (c) => c.json({ cross: "early" }));
