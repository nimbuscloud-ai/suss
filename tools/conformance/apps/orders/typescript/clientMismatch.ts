const BASE = process.env.ORDERS_URL ?? "http://localhost:8080";

// The server sends `quantity`. Every language's copy of this client reads
// `qty` instead, and every adapter has to report the same finding.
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
    return order.qty;
  }

  throw new Error(`unexpected status ${response.status}`);
}
