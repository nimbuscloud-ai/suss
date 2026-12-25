const BASE = "http://127.0.0.1:18765";

async function getJson<T>(path: string): Promise<{ data: T; status: number }> {
  const response = await fetch(`${BASE}${path}`);
  return {
    data: (await response.json()) as T,
    status: response.status,
  };
}

export async function orders() {
  const { data: order, status } = await getJson<{
    orderId: string;
    total: number;
  }>("/orders");
  if (status === 404) {
    return null;
  }
  return { orderId: order.orderId, total: order.total };
}

export async function users() {
  const { data: user, status } = await getJson<{
    userId: string;
    email: string;
  }>("/users");
  if (status === 404) {
    return null;
  }
  return { userId: user.userId, email: user.email };
}
