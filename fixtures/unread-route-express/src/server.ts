import express, { Router } from "express";
import { orders } from "./orders";
import { settings } from "./settings";

const app = express();
const admin = Router();

admin.get(settings.reports, listReports);
app.use("/admin", admin);
app.use(settings.base, orders);
app.listen(3000);

function listReports(req, res) {
  res.json([]);
}
