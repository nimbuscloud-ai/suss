import { Created } from "../helpers";

export async function loader() {
  const reply = new Created();
  return Response.json({ status: reply.status }, { status: reply.status });
}
