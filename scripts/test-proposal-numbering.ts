/** Disposable PostgreSQL only: never loads .env; inherited DATABASE_URL is replaced. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
import { Pool } from "pg";

async function main() {
  const bin = process.env.PG_TEST_BIN ?? "C:/Program Files/PostgreSQL/18/bin";
  const root = await mkdtemp(path.join(tmpdir(), "iecnet-proposal-test-"));
  const data = path.join(root, "data");
  const port = await new Promise<number>((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => { const port = (server.address() as net.AddressInfo).port; server.close(() => resolve(port)); });
  });
  const command = (name: string, args: string[]) => {
    const result = spawnSync(path.join(bin, name + (process.platform === "win32" ? ".exe" : "")), args, { stdio: "ignore", windowsHide: true, timeout: 60000 });
    if (result.error || result.status !== 0) throw new Error(`${name} failed: ${result.error?.message ?? result.status}`);
  };
  process.env.DATABASE_URL = `postgresql://proposal_test@127.0.0.1:${port}/postgres`;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let started = false;
  try {
    command("initdb", ["-D", data, "-U", "proposal_test", "-A", "trust", "--encoding=UTF8", "--locale=C", "--no-sync"]);
    started = true;
    command("pg_ctl", ["-D", data, "-l", path.join(root, "postgres.log"), "-o", `-F -h 127.0.0.1 -p ${port}`, "-w", "start"]);
    const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
    for (const entry of journal.entries.filter((entry: { idx: number }) => entry.idx < 38)) await pool.query(await readFile(`drizzle/${entry.tag}.sql`, "utf8"));
    await pool.query("INSERT INTO clients(id,name,code,created_at,updated_at) VALUES('client','Test','TEST',now(),now())");
    const insertOld = async (id: string, number: string, seq: number) => pool.query("INSERT INTO contracts(id,proposal_date,client_id,service_code,engagement_no,seq_no,proposal_number,contract_value,payment_status,status,created_at,updated_at) VALUES($1,'2026-01-01','client','A',1,$2,$3,100,'UNPAID','ACTIVE',now(),now())", [id, seq, number]);
    await insertOld("old1", "P.070/A/AP.2137-1/IX/2026", 70);
    await insertOld("old2", "P.070/A/AP.2137-2/XI/2026", 70);
    await insertOld("high", "P.099/B/AP.2137-1/XI/2026", 99);
    const old = (await pool.query("SELECT * FROM contracts ORDER BY id")).rows;
    await pool.query(await readFile("drizzle/0038_glossy_red_shift.sql", "utf8"));
    assert.deepEqual((await pool.query("SELECT * FROM contracts ORDER BY id")).rows, old);
    assert.equal((await pool.query("SELECT last_seq FROM proposal_number_counters WHERE year=2026")).rows[0].last_seq, 99);
    console.log("PASS migration captures max not count; duplicate historical sequences unchanged");
    const { getDb } = await import("../src/lib/db");
    const { allocateProposalSequence, listProposalNumberOptions, parseProposalOptionsDate, validateSelectedProposalSequence, ProposalNumberError } = await import("../src/lib/proposal-numbering");
    const { contracts } = await import("../src/lib/db/schema");
    const { generateProposalNumber } = await import("../src/lib/numbering");
    const db = getDb();
    const create = (date = "2026-12-01T00:00:00Z", selectedSeqNo?: number) => db.transaction(async tx => {
      const proposalDate = new Date(date);
      const seqNo = await allocateProposalSequence(tx, proposalDate, selectedSeqNo);
      const [row] = await tx.insert(contracts).values({ id: crypto.randomUUID(), clientId: "client", serviceCode: "A", engagementNo: 1, seqNo, proposalDate,
        proposalNumber: generateProposalNumber({ seqNo, serviceCode: "A", engagementNo: 1, proposalDate }), contractValue: "100", paymentStatus: "UNPAID", status: "ACTIVE", createdAt: new Date(), updatedAt: new Date() }).returning();
      return row;
    });
    await pool.query("DELETE FROM contracts WHERE id='high'");
    assert.equal((await create()).seqNo, 100);
    const rows = await Promise.all(Array.from({ length: 8 }, () => create()));
    assert.deepEqual(rows.map(row => row.seqNo).sort((a,b) => a-b), [101,102,103,104,105,106,107,108]);
    console.log("PASS deleted high-water mark retained; 8 parallel transactions allocate consecutive unique numbers");
    await assert.rejects(db.transaction(async tx => { await allocateProposalSequence(tx, new Date("2026-12-01")); throw new Error("rollback"); }), /rollback/);
    assert.equal((await create()).seqNo, 109);
    assert.equal((await create("2026-12-31T17:00:00Z")).seqNo, 1);
    assert.equal((await create("2027-02-01T00:00:00Z")).seqNo, 2);
    console.log("PASS rollback does not consume reservation; annual WIB reset and continuous months");
    await insertOld("imported", "P.150/A/AP.2137-1/XI/2026", 150);
    assert.equal((await create()).seqNo, 151);
    const beforeRead = (await pool.query("SELECT * FROM proposal_number_counters ORDER BY year")).rows;
    const emptyOptions = await listProposalNumberOptions(parseProposalOptionsDate("2030-01-01"));
    assert.deepEqual(emptyOptions, { year: 2030, nextSeqNo: 1, items: [{ seqNo: 1, kind: "NEXT" }], hasMore: false, nextAfterSeqNo: null });
    assert.deepEqual((await pool.query("SELECT * FROM proposal_number_counters ORDER BY year")).rows, beforeRead);
    assert.equal((await listProposalNumberOptions(parseProposalOptionsDate("2026-12-31T17:00:00Z"))).year, 2027);
    const options = await listProposalNumberOptions(new Date("2026-12-01"), 0, 3);
    assert.deepEqual(options.items, [{seqNo:1,kind:"GAP"},{seqNo:2,kind:"GAP"},{seqNo:3,kind:"GAP"},{seqNo:152,kind:"NEXT"}]);
    assert.equal(options.nextAfterSeqNo, 3);
    assert.equal(options.hasMore, true);
    assert.deepEqual((await listProposalNumberOptions(new Date("2026-12-01"), 3, 2)).items.map(item => item.seqNo), [4,5,152]);
    console.log("PASS options read-only including absent counter; gaps paginated and next always included; WIB year correct");
    // Fill the client example in a fresh year. VOID is occupied and duplicates deduplicate.
    for (const seq of [1,3,4,6,7]) await insertOld(`example-${seq}`, `P.${String(seq).padStart(3,"0")}/A/AP.2137-1/I/2028`, seq);
    await pool.query("UPDATE contracts SET status='VOID' WHERE id='example-3'");
    assert.deepEqual((await listProposalNumberOptions(parseProposalOptionsDate("2028-06-01"))).items.map(item => item.seqNo), [2,5,8]);
    await assert.rejects(create("2028-06-01", 3), error => error instanceof ProposalNumberError && error.status === 409 && error.code === "PROPOSAL_SEQUENCE_CONFLICT");
    assert.equal((await create("2028-06-01", 2)).seqNo, 2);
    assert.equal((await pool.query("SELECT last_seq FROM proposal_number_counters WHERE year=2028")).rows[0].last_seq, 7);
    const selectedRace = await Promise.allSettled(Array.from({length: 8}, () => create("2028-06-01", 5)));
    assert.equal(selectedRace.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(selectedRace.filter(result => result.status === "rejected" && result.reason instanceof ProposalNumberError && result.reason.status === 409).length, 7);
    const autoRace = await Promise.allSettled([create("2028-06-01", 8), create("2028-06-01")]);
    const fulfilled = autoRace.filter(result => result.status === "fulfilled").map(result => result.value.seqNo);
    assert.equal(new Set(fulfilled).size, fulfilled.length);
    assert.ok(fulfilled.includes(8));
    const rejected = autoRace.filter(result => result.status === "rejected");
    assert.ok(rejected.length === 0 || rejected.every(result => result.reason instanceof ProposalNumberError && result.reason.status === 409));
    await pool.query("DELETE FROM contracts WHERE id='example-4'");
    await assert.rejects(db.transaction(async tx => { await allocateProposalSequence(tx, new Date("2028-06-01"), 4); throw new Error("selected rollback"); }), /selected rollback/);
    assert.ok((await listProposalNumberOptions(parseProposalOptionsDate("2028-06-01"))).items.some(item => item.seqNo === 4 && item.kind === "GAP"));
    assert.equal((await create("2028-06-01", 4)).seqNo, 4);
    await assert.rejects(create("2028-06-01", 100), error => error instanceof ProposalNumberError && error.status === 400);
    console.log("PASS example gaps; VOID unavailable; selected gap preserves highwater; 8-way same-number race; auto/selected race; deletion reuse; rollback; skip-ahead rejected");
    for (const value of [null,"2",0,-1,1.5,NaN,Infinity,2147483648]) assert.throws(() => validateSelectedProposalSequence(value), /tidak valid/);
    for (const date of [null,"","2026-02-30","2026-13-01","2026-12-01junk","2026-02-30T12:00:00Z"]) assert.throws(() => parseProposalOptionsDate(date), /tidak valid/);
    for (const [after,limit] of [[-1,100],[0,0],[0,201],[1.5,100]]) await assert.rejects(listProposalNumberOptions(new Date("2026-12-01"),after,limit), /tidak valid/);
    console.log("PASS invalid selection/date/pagination rejected");
    await pool.query("UPDATE proposal_number_counters SET last_seq=2147483647 WHERE year=2026");
    await assert.rejects(create(), /batas/);
    const exhausted = await listProposalNumberOptions(new Date("2026-12-01"),0,2);
    assert.equal(exhausted.nextSeqNo, null);
    assert.deepEqual(exhausted.items.map(item => item.seqNo), [1,2]);
    assert.equal((await create("2026-12-01",1)).seqNo,1);
    assert.equal((await pool.query("SELECT last_seq FROM proposal_number_counters WHERE year=2026")).rows[0].last_seq,2147483647);
    console.log("PASS imported higher number advances floor; integer overflow rejected");
    const route = await readFile("app/api/contracts/route.ts", "utf8");
    assert.doesNotMatch(route, /body\.seqNo/);
    assert.match(route, /db\.transaction/);
    assert.match(route, /body\.selectedSeqNo/);
    assert.doesNotMatch(route, /body\.proposalNumber/);
    console.log("PASS create route ignores legacy seqNo/full number, accepts explicit selectedSeqNo; all checks passed on disposable DB only");
    if (process.env.PROPOSAL_TEST_HTTP === "1") {
      const { runProposalHttpTests } = await import("./test-proposal-http");
      await runProposalHttpTests(pool, root);
    }
  } finally {
    await pool.end();
    if (started) command("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    console.log(`Stopped disposable cluster: ${root}`);
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
