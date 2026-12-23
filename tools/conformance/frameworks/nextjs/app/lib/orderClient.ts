export async function listOrders() {
  const response = await fetch("/api/orders");
  if (response.status === 401) {
    return null;
  }

  const body = await response.json();
  return body.orders;
}

export async function createOrder(product: string) {
  const response = await fetch("/api/orders", {
    method: "POST",
    body: JSON.stringify({ product }),
  });
  if (response.status === 401) {
    const failure = await response.json();
    throw new Error(failure.message);
  }

  if (response.status === 400) {
    const failure = await response.json();
    throw new Error(failure.error);
  }

  const order = await response.json();
  return order.id;
}

export async function orderProduct(id: string) {
  const response = await fetch(`/api/orders/${id}`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.message ?? body.error);
  }

  return body.product;
}

export async function cancelOrder(id: string) {
  const response = await fetch(`/api/orders/${id}`, { method: "DELETE" });
  if (response.status === 401) {
    throw new Error("sign in first");
  }

  return response.status === 204;
}
