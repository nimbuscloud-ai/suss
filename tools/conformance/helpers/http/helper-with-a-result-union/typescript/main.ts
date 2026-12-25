const BASE = "http://127.0.0.1:18765";

type SafeResult =
  | { ok: true; response: Response }
  | { ok: false; error: unknown };

async function safeGet(path: string): Promise<SafeResult> {
  try {
    const response = await fetch(`${BASE}${path}`);
    return { ok: true, response };
  } catch (error) {
    return { ok: false, error };
  }
}

export async function orders() {
  const result = await safeGet("/orders");
  if (!result.ok) {
    return result.error ? null : null;
  }
  if (result.response.status === 404) {
    return null;
  }
  const body = (await result.response.json()) as {
    orderId: string;
    total: number;
  };
  return { orderId: body.orderId, total: body.total };
}

export async function users() {
  const result = await safeGet("/users");
  if (!result.ok) {
    return result.error ? null : null;
  }
  if (result.response.status === 404) {
    return null;
  }
  const body = (await result.response.json()) as {
    userId: string;
    email: string;
  };
  return { userId: body.userId, email: body.email };
}
