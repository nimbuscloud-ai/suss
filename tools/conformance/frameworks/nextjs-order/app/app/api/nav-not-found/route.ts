import { notFound } from "next/navigation";

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("missing") === "1") {
    notFound();
  }
  return Response.json({ found: true });
}
