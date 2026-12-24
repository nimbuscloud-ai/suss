import { loadItem } from "@/lib/helpers";

export async function GET(request: Request) {
  const url = new URL(request.url);
  let code = 500;
  try {
    loadItem(url.searchParams.get("id"));
    code = 200;
  } catch {
    // keep 500
  }
  return Response.json({ code }, { status: code });
}
