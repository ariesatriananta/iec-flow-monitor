export const dynamic = "force-dynamic"

import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { clients, contracts, settings } from "@/lib/db/schema";
import { generateProposalNumber } from "@/lib/numbering";
import { requireAdmin } from "@/lib/auth/server";
import { recordAuditLog } from "@/lib/audit-log";
import { allocateProposalSequence, ProposalNumberError, validateSelectedProposalSequence } from "@/lib/proposal-numbering";

export async function GET() {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;

  const db = getDb();
  const rows = await db
    .select({ contract: contracts, client: clients })
    .from(contracts)
    .leftJoin(clients, eq(contracts.clientId, clients.id));

  const data = rows.map(({ contract, client }) => ({
    ...contract,
    client: client ?? undefined,
  }));

  return NextResponse.json(data);
}

export async function POST(request: Request) {
  const auth = await requireAdmin();
  if ("response" in auth) return auth.response;

  const body = await request.json();

  if (
    !body?.clientId ||
    !body?.proposalDate ||
    !body?.serviceCode ||
    body?.contractValue === undefined ||
    !body?.paymentStatus ||
    !body?.status
  ) {
    return NextResponse.json(
      { error: "Data contract belum lengkap" },
      { status: 400 }
    );
  }

  const now = new Date();
  const proposalDate = new Date(body.proposalDate);
  if (!Number.isFinite(proposalDate.getTime()) || !['A', 'B'].includes(body.serviceCode)) {
    return NextResponse.json({ error: "Tanggal proposal atau service tidak valid" }, { status: 400 });
  }
  const db = getDb();
  try {
    validateSelectedProposalSequence(body.selectedSeqNo);
    const created = await db.transaction(async (tx) => {
      const seqNo = await allocateProposalSequence(tx, proposalDate, body.selectedSeqNo);
      // Serialize engagements across years as well for the same client.
      await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, body.clientId)).for("update");
      const [settingsRow] = await tx
        .select({ numberingPrefix: settings.numberingPrefix })
        .from(settings)
        .limit(1);
      const [{ maxEngagement }] = await tx
        .select({ maxEngagement: sql<number>`coalesce(max(${contracts.engagementNo}), 0)` })
        .from(contracts)
        .where(and(eq(contracts.clientId, body.clientId), eq(contracts.serviceCode, body.serviceCode)));
      const engagementNo = Number(maxEngagement ?? 0) + 1;
      const proposalNumber = generateProposalNumber({
        seqNo,
        serviceCode: body.serviceCode,
        engagementNo,
        proposalDate,
        numberingPrefix: settingsRow?.numberingPrefix,
      });

      const [row] = await tx
        .insert(contracts)
        .values({
          id: crypto.randomUUID(),
          proposalDate,
          clientId: body.clientId,
          serviceCode: body.serviceCode,
          engagementNo,
          seqNo,
          proposalNumber,
          contractTitle: body.contractTitle ?? null,
          contractValue: body.contractValue.toString(),
          paymentStatus: body.paymentStatus,
          status: body.status,
          notes: body.notes ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return row;
    });

    await recordAuditLog({
      module: "CONTRACT",
      entityId: created.id,
      action: "CREATE",
      actor: auth.user,
      details: {
        proposalNumber: created.proposalNumber,
        clientId: created.clientId,
        status: created.status,
      },
    });

    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof ProposalNumberError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    throw error;
  }
}
