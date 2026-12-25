import axios from "axios";

const client = axios.create({ baseURL: "http://127.0.0.1:18765" });
client.interceptors.response.use((response) => response.data);

export async function loadItem(flag: boolean) {
  let method = "GET";
  let url = "/orders";
  if (flag) {
    method = "POST";
    url = "/admin/orders";
  }
  const data = (await client.request({ method, url })) as unknown as {
    orderId: string;
    status: string;
  };
  return { orderId: data.orderId, status: data.status };
}
