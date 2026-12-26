import { billing } from "billing-sdk";

import { readParcel } from "./parcels/index.js";

const BASE = process.env.SHOP_URL ?? "http://localhost:8080";

// Two callers. Only the PUT sends the 422.
async function readOrder(response: Response) {
  if (response.status === 422) {
    return null;
  }

  return response.json();
}

export async function fetchOrder(id: string) {
  return readOrder(await fetch(`${BASE}/orders/${id}`));
}

export async function renameOrder(id: string, name: string) {
  return readOrder(
    await fetch(`${BASE}/orders/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }),
  );
}

// The caller tests a status of its own after the handler, and no route sends it.
export async function fetchLines(id: string) {
  const response = await fetch(`${BASE}/orders/${id}/lines`);
  const lines = await readOrder(response);
  if (response.status === 409) {
    return [];
  }

  return lines;
}

// Two callers, and neither route sends the 410.
async function readShipment(response: Response) {
  if (response.status === 410) {
    return null;
  }

  return response.json();
}

export async function fetchShipment(id: string) {
  return readShipment(await fetch(`${BASE}/shipments/${id}`));
}

export async function moveShipment(id: string) {
  return readShipment(
    await fetch(`${BASE}/shipments/${id}`, { method: "PUT" }),
  );
}

// The caller tests the same status as the handler does.
export async function cancelShipment(id: string) {
  const response = await fetch(`${BASE}/shipments/${id}`, { method: "DELETE" });
  if (response.status === 410) {
    return "gone";
  }

  return readShipment(response);
}

// One caller.
async function readCarrier(response: Response) {
  if (response.status === 409) {
    return null;
  }

  return response.json();
}

export async function fetchCarrier(id: string) {
  return readCarrier(await fetch(`${BASE}/carriers/${id}`));
}

// The second caller sends its request through a library.
async function readInvoice(response: Response) {
  if (response.status === 402) {
    return null;
  }

  return response.json();
}

export async function fetchInvoice(id: string) {
  return readInvoice(await fetch(`${BASE}/invoices/${id}`));
}

export async function payInvoice(id: string) {
  return readInvoice(await billing.send("POST", `/invoices/${id}/pay`));
}

// Two handlers pass the response on to a third.
async function readReply(response: Response) {
  if (response.status === 423) {
    return null;
  }

  return response.json();
}

async function readPayment(response: Response) {
  if (response.status === 402) {
    return null;
  }

  return readReply(response);
}

async function readRefund(response: Response) {
  if (response.status === 409) {
    return null;
  }

  return readReply(response);
}

export async function fetchPayment(id: string) {
  return readPayment(await fetch(`${BASE}/payments/${id}`));
}

export async function fetchRefund(id: string) {
  return readRefund(await fetch(`${BASE}/refunds/${id}`));
}

export async function fetchParcel(id: string) {
  return readParcel(await fetch(`${BASE}/parcels/${id}`));
}

// The helper sends the request and tests the status.
async function getReturn(path: string) {
  const response = await fetch(`${BASE}${path}`);
  if (response.status === 424) {
    return null;
  }

  return response.json();
}

export async function fetchReturn(id: string) {
  return getReturn(`/returns/${id}`);
}

export async function fetchReturnLines(id: string) {
  return getReturn(`/returns/${id}/lines`);
}
