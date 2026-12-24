import { crossApp } from "./crossApp.js";

crossApp.get("/late", (c) => c.json({ cross: "late" }));
