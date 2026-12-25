import axios from "axios";

const client = axios.create({ baseURL: "http://127.0.0.1:18765" });
client.interceptors.response.use((response) => response.data);

export async function orders() {
  const data = (await client.get("/orders")) as unknown as {
    orderId: string;
    total: number;
  };
  return { orderId: data.orderId, total: data.total };
}

export async function users() {
  const data = (await client.get("/users")) as unknown as {
    userId: string;
    email: string;
  };
  return { userId: data.userId, email: data.email };
}
