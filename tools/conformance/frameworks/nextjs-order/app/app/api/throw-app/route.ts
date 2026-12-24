export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("fail") === "1") {
    throw new Error("app boom");
  }
  return Response.json({ ok: true });
}
