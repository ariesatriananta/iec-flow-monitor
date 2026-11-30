import { eq, sql } from "drizzle-orm";
import { contracts, proposalNumberCounters } from "./db/schema";
import type { DocumentNumberTransaction } from "./document-numbering";
import { nextDocumentSequence } from "./document-number-sequence";
import { getJakartaMonthYear } from "./numbering";

/** Reserve inside the same transaction as the contract insert. Never trust client seqNo. */
export async function allocateProposalSequence(tx: DocumentNumberTransaction, date: Date) {
  if (!Number.isFinite(date.getTime())) throw new Error("Tanggal proposal tidak valid");
  const { year } = getJakartaMonthYear(date);
  await tx.insert(proposalNumberCounters).values({ year, lastSeq: 0 }).onConflictDoNothing();
  const [counter] = await tx.select().from(proposalNumberCounters)
    .where(eq(proposalNumberCounters.year, year)).for("update");
  // Persisted number is authoritative for historical year/sequence, not row count.
  const result = await tx.execute<{ max: string }>(sql`
    SELECT coalesce(max(split_part(split_part(${contracts.proposalNumber}, '/', 1), '.', 2)::numeric), 0)::text AS max
    FROM ${contracts}
    WHERE ${contracts.proposalNumber} ~ ${`^P\\.[0-9]+/[^/]+/[^/]+/[IVX]+/${year}$`}
  `);
  const seqNo = nextDocumentSequence(counter.lastSeq, result.rows[0]?.max ?? "0");
  await tx.update(proposalNumberCounters).set({ lastSeq: seqNo, updatedAt: new Date() })
    .where(eq(proposalNumberCounters.year, year));
  return seqNo;
}
