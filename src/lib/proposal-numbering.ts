import { eq, sql } from "drizzle-orm";
import { getDb } from "./db";
import { contracts, proposalNumberCounters } from "./db/schema";
import type { DocumentNumberTransaction } from "./document-numbering";
import { nextDocumentSequence } from "./document-number-sequence";
import { getJakartaMonthYear } from "./numbering";

const MAX_SEQUENCE = 2_147_483_647;

export class ProposalNumberError extends Error {
  constructor(message: string, public readonly code: string, public readonly status: number) { super(message); }
}

export function validateSelectedProposalSequence(value: unknown): asserts value is number | undefined {
  if (value !== undefined && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_SEQUENCE)) {
    throw new ProposalNumberError("Pilihan nomor proposal tidak valid", "INVALID_PROPOSAL_SEQUENCE", 400);
  }
}

export function parseProposalOptionsDate(value: string | null): Date {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/);
  if (!match) throw new ProposalNumberError("Tanggal proposal tidak valid", "INVALID_PROPOSAL_DATE", 400);
  const [, year, month, day] = match;
  const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`);
  const date = new Date(value!.length === 10 ? `${value}T00:00:00+07:00` : value!);
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== `${year}-${month}-${day}` || Number(year) < 1) {
    throw new ProposalNumberError("Tanggal proposal tidak valid", "INVALID_PROPOSAL_DATE", 400);
  }
  return date;
}

async function occupiedSequences(db: Pick<DocumentNumberTransaction, "execute">, year: number) {
  const result = await db.execute<{ seq: string }>(sql`
    SELECT DISTINCT split_part(split_part(${contracts.proposalNumber}, '/', 1), '.', 2)::numeric::text AS seq
    FROM ${contracts}
    WHERE ${contracts.proposalNumber} ~ ${`^P\\.[0-9]+/[^/]+/[^/]+/[IVX]+/${year}$`}
  `);
  return result.rows.map(row => BigInt(row.seq)).filter(seq => seq > BigInt(0)).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

/** Read-only preview: never creates or reserves a counter. Gaps are cursor paginated. */
export async function listProposalNumberOptions(date: Date, afterSeqNo = 0, limit = 100) {
  if (!Number.isFinite(date.getTime())) throw new ProposalNumberError("Tanggal proposal tidak valid", "INVALID_PROPOSAL_DATE", 400);
  if (!Number.isSafeInteger(afterSeqNo) || afterSeqNo < 0 || afterSeqNo > MAX_SEQUENCE || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new ProposalNumberError("Parameter halaman nomor tidak valid", "INVALID_PROPOSAL_OPTIONS_PAGE", 400);
  }
  const { year } = getJakartaMonthYear(date);
  const db = getDb();
  const [counter] = await db.select().from(proposalNumberCounters).where(eq(proposalNumberCounters.year, year));
  const occupied = await occupiedSequences(db, year);
  const maximum = occupied.at(-1) ?? BigInt(0);
  const floor = BigInt(counter?.lastSeq ?? 0) > maximum ? BigInt(counter?.lastSeq ?? 0) : maximum;
  const nextSeqNo = floor < BigInt(MAX_SEQUENCE) ? Number(floor) + 1 : null;
  const upper = Number(floor < BigInt(MAX_SEQUENCE) ? floor : BigInt(MAX_SEQUENCE));
  const gaps: number[] = [];
  let candidate = afterSeqNo + 1;
  for (const value of [...occupied, BigInt(upper) + BigInt(1)]) {
    if (candidate > upper || gaps.length > limit) break;
    if (value < BigInt(candidate)) continue;
    const end = value > BigInt(upper) ? upper : Number(value) - 1;
    while (candidate <= end && gaps.length <= limit) gaps.push(candidate++);
    if (value <= BigInt(MAX_SEQUENCE)) candidate = Number(value) + 1;
  }
  const hasMore = gaps.length > limit;
  const page = gaps.slice(0, limit);
  return {
    year, nextSeqNo,
    items: [...page.map(seqNo => ({ seqNo, kind: "GAP" as const })), ...(nextSeqNo === null ? [] : [{ seqNo: nextSeqNo, kind: "NEXT" as const }])],
    hasMore, nextAfterSeqNo: hasMore ? page[page.length - 1] : null,
  };
}

/** Lock in the SAME transaction as insert, shared by automatic and explicitly selected writers. */
export async function allocateProposalSequence(tx: DocumentNumberTransaction, date: Date, selectedSeqNo?: number) {
  validateSelectedProposalSequence(selectedSeqNo);
  if (!Number.isFinite(date.getTime())) throw new Error("Tanggal proposal tidak valid");
  const { year } = getJakartaMonthYear(date);
  await tx.insert(proposalNumberCounters).values({ year, lastSeq: 0 }).onConflictDoNothing();
  const [counter] = await tx.select().from(proposalNumberCounters)
    .where(eq(proposalNumberCounters.year, year)).for("update");
  // Persisted number is authoritative, including VOID and historical duplicates.
  const occupied = await occupiedSequences(tx, year);
  const maximum = occupied.at(-1) ?? BigInt(0);
  const floor = BigInt(counter.lastSeq) > maximum ? BigInt(counter.lastSeq) : maximum;
  let seqNo: number;
  if (selectedSeqNo === undefined) seqNo = nextDocumentSequence(counter.lastSeq, maximum.toString());
  else {
    if (occupied.some(seq => seq === BigInt(selectedSeqNo))) {
      throw new ProposalNumberError("Nomor proposal sudah digunakan. Muat ulang pilihan nomor dan pilih nomor lain.", "PROPOSAL_SEQUENCE_CONFLICT", 409);
    }
    if (BigInt(selectedSeqNo) > floor + BigInt(1)) {
      throw new ProposalNumberError("Nomor proposal tidak termasuk pilihan yang tersedia", "INVALID_PROPOSAL_SEQUENCE", 400);
    }
    seqNo = selectedSeqNo;
  }
  const highWater = floor > BigInt(seqNo) ? floor : BigInt(seqNo);
  if (highWater > BigInt(MAX_SEQUENCE)) throw new Error("Urutan nomor dokumen sudah mencapai batas");
  await tx.update(proposalNumberCounters).set({ lastSeq: Number(highWater), updatedAt: new Date() })
    .where(eq(proposalNumberCounters.year, year));
  return seqNo;
}
