import { NextRequest, NextResponse } from "next/server";
import { getPublicProposalById } from "@/lib/publicServerActions";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const result = await getPublicProposalById(id);
  return NextResponse.json(result.body, { status: result.status });
}
