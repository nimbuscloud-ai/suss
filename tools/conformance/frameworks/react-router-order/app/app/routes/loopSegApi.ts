export async function loader({ request }: { request: Request }) {
  const seg = new URL(request.url).pathname.split("/").at(-1) ?? "";
  return Response.json({ seg });
}
