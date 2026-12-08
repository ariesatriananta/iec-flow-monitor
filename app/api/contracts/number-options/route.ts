export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth/server";
import { listProposalNumberOptions, parseProposalOptionsDate, ProposalNumberError } from "@/lib/proposal-numbering";

export async function GET(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;
  try {
    const params = new URL(request.url).searchParams;
    const proposalDate = parseProposalOptionsDate(params.get("proposalDate"));
    const integerParam = (name: string, fallback: number) => {
      const raw = params.get(name);
      if (raw === null) return fallback;
      if (!/^\d+$/.test(raw)) throw new ProposalNumberError("Parameter halaman nomor tidak valid", "INVALID_PROPOSAL_OPTIONS_PAGE", 400);
      return Number(raw);
    };
    const options = await listProposalNumberOptions(proposalDate, integerParam("afterSeqNo", 0), integerParam("limit", 100));
    return NextResponse.json(options, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ProposalNumberError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    throw error;
  }
}
