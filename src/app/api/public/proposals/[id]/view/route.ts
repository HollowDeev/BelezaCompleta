import { NextRequest, NextResponse } from "next/server";
import { recordPublicProposalFirstView } from "@/lib/publicServerActions";

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const result = await recordPublicProposalFirstView(id);
  return NextResponse.json(result.body, { status: result.status });
}
