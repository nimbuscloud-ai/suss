import { initClient } from "@ts-rest/core";

import { contract } from "./contract";

const client = initClient(contract, {
  baseUrl: "",
  baseHeaders: { authorization: "counter" },
});

export async function loadParcel(id: string) {
  const result = await client.parcels.getParcel({ params: { id } });
  if (result.status === 404) {
    return null;
  }

  if (result.status === 200) {
    return result.body.weight;
  }

  throw new Error("The parcel did not load");
}

export async function sendParcel(weight: number) {
  const result = await client.parcels.sendParcel({ body: { weight } });
  if (result.status === 201) {
    return result.body.id;
  }

  if (result.status === 401) {
    throw new Error(result.body.message);
  }

  throw new Error("The parcel was not accepted");
}

export async function listParcels() {
  const result = await client.parcels.listParcels();
  if (result.status !== 200) {
    throw new Error("The shelf did not load");
  }

  return result.body.parcels;
}

export async function parcelWeight(id: string) {
  const response = await fetch(`/api/parcels/${id}`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.message);
  }

  return body.weight;
}

export async function cancelParcel(id: string) {
  const response = await fetch(`/api/parcels/${id}`, { method: "DELETE" });
  return response.status === 204;
}

export async function openingTime() {
  const response = await fetch("/api/hours");
  const hours = await response.json();
  return hours.opens;
}
