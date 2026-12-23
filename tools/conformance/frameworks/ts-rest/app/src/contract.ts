import { initContract } from "@ts-rest/core";
import { z } from "zod";

const c = initContract();

const Parcel = z.object({ id: z.string(), weight: z.number() });
const Problem = z.object({ message: z.string() });

const parcels = c.router({
  sendParcel: {
    method: "POST",
    path: "/parcels",
    body: z.object({ weight: z.number() }),
    responses: { 201: Parcel, 401: Problem },
  },
  getParcel: {
    method: "GET",
    path: "/parcels/:id",
    responses: { 200: Parcel, 404: Problem },
  },
  listParcels: {
    method: "GET",
    path: "/parcels",
    responses: { 200: z.object({ parcels: Parcel.array() }) },
  },
  cancelParcel: {
    method: "DELETE",
    path: "/parcels/:id",
    body: c.noBody(),
    responses: { 204: c.noBody() },
  },
});

export const contract = c.router(
  {
    parcels,
    openingHours: {
      method: "GET",
      path: "/hours",
      responses: { 200: z.object({ opens: z.string() }) },
    },
  },
  { pathPrefix: "/api" },
);
