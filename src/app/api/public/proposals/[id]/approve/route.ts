import { NextRequest, NextResponse } from "next/server";
import { approvePublicProposal } from "@/lib/publicServerActions";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const body = await req.json().catch(() => ({}));
  const options =
    body && (typeof body.chosenDate === "string" || typeof body.chosenTime === "string")
      ? {
          chosenDate: typeof body.chosenDate === "string" ? body.chosenDate : undefined,
          chosenTime: typeof body.chosenTime === "string" ? body.chosenTime : undefined,
        }
      : undefined;

  const result = await approvePublicProposal(id, options);
  return NextResponse.json(result.body, { status: result.status });
}
