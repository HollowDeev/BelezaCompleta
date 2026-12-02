import { NextResponse, connection } from "next/server";
import { getPublicBusySlots } from "@/lib/publicServerActions";

export async function GET() {
  await connection();
  const result = await getPublicBusySlots();
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}
