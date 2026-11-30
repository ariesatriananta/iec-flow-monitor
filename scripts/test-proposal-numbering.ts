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
    const { allocateProposalSequence } = await import("../src/lib/proposal-numbering");
    const { contracts } = await import("../src/lib/db/schema");
    const { generateProposalNumber } = await import("../src/lib/numbering");
    const db = getDb();
    const create = (date = "2026-12-01T00:00:00Z") => db.transaction(async tx => {
      const proposalDate = new Date(date);
      const seqNo = await allocateProposalSequence(tx, proposalDate);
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
    await pool.query("UPDATE proposal_number_counters SET last_seq=2147483647 WHERE year=2026");
    await assert.rejects(create(), /batas/);
    console.log("PASS imported higher number advances floor; integer overflow rejected");
    const route = await readFile("app/api/contracts/route.ts", "utf8");
    assert.doesNotMatch(route, /body\.seqNo/);
    assert.match(route, /db\.transaction/);
    console.log("PASS create route no longer trusts browser seqNo; all checks passed on disposable DB only");
  } finally {
    await pool.end();
    if (started) command("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    console.log(`Stopped disposable cluster: ${root}`);
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
