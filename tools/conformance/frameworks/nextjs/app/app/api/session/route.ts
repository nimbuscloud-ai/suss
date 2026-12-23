import { cookies } from "next/headers";
import { notFound } from "next/navigation";

export async function GET() {
  const jar = await cookies();
  const session = jar.get("session");
  if (!session) {
    notFound();
  }

  return Response.json({ session: session.value });
}
