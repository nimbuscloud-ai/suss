import { registry } from "./table.js";

registry.orders = (app) => {
  app.get("/table/orders", (_req, res) => {
    res.status(200).json({ table: "orders" });
  });
};

registry.users = (app) => {
  app.get("/table/users", (_req, res) => {
    res.status(200).json({ table: "users" });
  });
};
