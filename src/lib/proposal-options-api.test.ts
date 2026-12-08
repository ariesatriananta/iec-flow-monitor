import test from "node:test";
import assert from "node:assert/strict";
import { createContract, fetchProposalNumberOptions } from "./api/contracts";
import { parseProposalOptionsDate, validateSelectedProposalSequence } from "./proposal-numbering";

test("options helper reads the real envelope and sends encoded date and gap cursor", async (t) => {
  const response = { year: 2026, nextSeqNo: 8, items: [{ seqNo: 2, kind: "GAP" }, { seqNo: 5, kind: "GAP" }, { seqNo: 8, kind: "NEXT" }], hasMore: false, nextAfterSeqNo: null };
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    assert.equal(url.pathname, "/api/contracts/number-options");
    assert.equal(url.searchParams.get("proposalDate"), "2026-12-08T00:00:00.000Z");
    assert.equal(url.searchParams.get("afterSeqNo"), "1");
    assert.equal(url.searchParams.get("limit"), "25");
    assert.equal(init?.cache, "no-store");
    return Response.json(response);
  });
  assert.deepEqual(await fetchProposalNumberOptions(new Date("2026-12-08T00:00:00Z"), { afterSeqNo: 1, limit: 25 }), response);
});

test("create helper sends explicit selection separately from legacy preview field", async (t) => {
  t.mock.method(globalThis, "fetch", async (_input: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.selectedSeqNo, 2);
    assert.equal(body.seqNo, 999);
    return Response.json({ ...body, id: "test", proposalNumber: "P.002/A/AP.2137-1/XII/2026", createdAt: "2026-12-08", updatedAt: "2026-12-08" });
  });
  await createContract({ clientId: "c", proposalDate: new Date("2026-12-08"), serviceCode: "A", contractValue: 100, status: "ACTIVE", paymentStatus: "UNPAID", selectedSeqNo: 2, seqNo: 999 });
});

test("selection validation rejects null, strings, fractions, negatives and overflow", () => {
  for (const value of [null, "2", 0, -1, 1.5, Infinity, 2147483648]) assert.throws(() => validateSelectedProposalSequence(value));
  for (const value of [undefined, 1, 2147483647]) assert.doesNotThrow(() => validateSelectedProposalSequence(value));
});

test("options date parser rejects invalid calendars and preserves explicit timezone", () => {
  for (const value of [null, "", "2026-02-30", "2026-13-01", "0000-01-01", "2026-12-08T10:00:00"]) assert.throws(() => parseProposalOptionsDate(value));
  assert.equal(parseProposalOptionsDate("2026-12-08").toISOString(), "2026-12-07T17:00:00.000Z");
  assert.equal(parseProposalOptionsDate("2026-12-31T17:00:00Z").getUTCFullYear(), 2026);
});
