import { createExpressEndpoints, initServer } from "@ts-rest/express";
import express from "express";

import { requireSender } from "./auth";
import { contract } from "./contract";

const app = express();
app.use(express.json());

const shelf = [{ id: "p1", weight: 2 }];
const s = initServer();

const router = s.router(contract, {
  parcels: {
    sendParcel: {
      middleware: [requireSender],
      handler: async ({ body }) => {
        return { status: 201, body: { id: "p2", weight: body.weight } };
      },
    },
    getParcel: async ({ params: { id } }) => {
      const parcel = shelf.find((one) => one.id === id);
      if (!parcel) {
        return { status: 404, body: { message: "Nothing on that shelf" } };
      }

      return { status: 200, body: parcel };
    },
    listParcels: async () => ({ status: 200, body: { parcels: shelf } }),
    cancelParcel: async () => {
      return { status: 204, body: undefined };
    },
  },
  openingHours: async () => ({ status: 200, body: { opens: "09:00" } }),
});

createExpressEndpoints(contract, router, app);

app.listen(Number(process.env.PORT ?? 3000));
