import { Created } from "@/lib/helpers";

export async function GET() {
  const reply = new Created();
  return Response.json({ status: reply.status }, { status: reply.status });
}
