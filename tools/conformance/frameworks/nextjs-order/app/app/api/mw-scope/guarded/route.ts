export async function GET() {
  return Response.json({ scope: "guarded" });
}
