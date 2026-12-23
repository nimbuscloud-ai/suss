import { type NextRequest, NextResponse } from "next/server";

import { findOrder } from "@/lib/orders";

interface Context {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, { params }: Context) {
  const { id } = await params;
  const order = await findOrder(id);
  if (!order) {
    return NextResponse.json({ error: "no such order" }, { status: 404 });
  }

  return NextResponse.json({ id: order.id, product: order.product });
}

export async function DELETE() {
  return new Response(null, { status: 204 });
}
