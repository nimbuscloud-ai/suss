import express from "express";

import * as kitchen from "./kitchen.js";
import breads from "./routes/breads.js";
import { cakes } from "./routes/cakes.js";
import staff from "./staff.js";

const app = express();

app.use(express.json());

app.use("/breads", breads);
app.use("/cakes", cakes);
app.get("/ovens", staff.requireStaff, kitchen.listOvens);

const { pies } = await import("./routes/pies.js");
app.use("/pies", pies);

const sweets = await import("./routes/sweets.js");
app.use("/tarts", sweets.tarts);
app.use("/buns", (await import("./routes/sweets.js")).buns);

const { default: orders } = await import("./routes/orders.js");
app.use("/orders", orders);

const { addDeliveries } = await import("./deliveries.js");
addDeliveries(app);

app.use((_req, res) => {
  res.status(404).json({ error: "We don't bake that" });
});

app.listen(process.env.PORT || 3000);
