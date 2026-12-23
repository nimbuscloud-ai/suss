import { allOrders } from "@/lib/orders";

export async function GET() {
  const orders = await allOrders();
  return Response.json({ orders });
}

export async function POST(request: Request) {
  const body = await request.json();
  if (!body.product) {
    return Response.json({ error: "product is required" }, { status: 400 });
  }

  return Response.json({ id: "2", product: body.product }, { status: 201 });
}
