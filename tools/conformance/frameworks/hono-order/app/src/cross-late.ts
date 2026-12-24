import { crossApp } from "./cross-app.js";

crossApp.get("/late", (c) => c.json({ cross: "late" }));
