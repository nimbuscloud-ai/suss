const BASE = process.env.ORDERS_URL ?? "http://localhost:8080";

export async function createOrder(quantity: number): Promise<number | null> {
  const response = await fetch(`${BASE}/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quantity }),
  });
  if (response.status === 400) {
    return null;
  }

  if (response.status === 201) {
    const order = await response.json();
    return order.quantity;
  }

  throw new Error(`unexpected status ${response.status}`);
}

export async function fetchOrder(id: string): Promise<number | null> {
  const response = await fetch(`${BASE}/orders/${id}`);
  if (response.status === 404) {
    return null;
  }

  const order = await response.json();
  return order.quantity;
}

export async function placeOrder(
  quantity: number,
  express: boolean,
): Promise<string> {
  const path = express ? "/orders/express" : "/orders";
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quantity }),
  });
  if (response.status !== 201) {
    throw new Error(`unexpected status ${response.status}`);
  }

  const order = await response.json();
  return order.id;
}

export async function orderExists(id: string): Promise<boolean> {
  const response = await fetch(`/orders/${id}`, { method: "HEAD" });
  return response.ok;
}
