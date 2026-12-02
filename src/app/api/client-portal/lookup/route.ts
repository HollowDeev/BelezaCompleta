import { NextRequest, NextResponse } from "next/server";
import { lookupClientPortalRecords } from "@/lib/clientPortalLookup";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const phone = typeof body?.phone === "string" ? body.phone : "";

  const result = await lookupClientPortalRecords(phone);
  return NextResponse.json(result.body, { status: result.status });
}

export async function GET(req: NextRequest) {
  const phone = req.nextUrl.searchParams.get("phone") || "";

  const result = await lookupClientPortalRecords(phone);
  return NextResponse.json(result.body, { status: result.status });
}
