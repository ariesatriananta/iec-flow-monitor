/** Called only by test-proposal-numbering against its freshly initialized cluster. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import type { Pool } from "pg";

export async function runProposalHttpTests(pool: Pool, fixtureRoot: string) {
  const appRoot = path.join(fixtureRoot, "http-app");
  await mkdir(appRoot);
  for (const item of ["app", "src", "public", "package.json", "tsconfig.json", "next-env.d.ts", "next.config.mjs", "middleware.ts", "tailwind.config.ts", "postcss.config.js"]) {
    await cp(path.resolve(item), path.join(appRoot, item), { recursive: true });
  }
  await symlink(path.resolve("node_modules"), path.join(appRoot, "node_modules"), "junction");
  const port = await new Promise<number>(resolve => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
  const secret = "proposal-http-disposable-only";
  const history = (await pool.query("SELECT * FROM contracts ORDER BY id")).rows;
  const cookie = (id: string, role = "ADMIN") => {
    const encoded = Buffer.from(JSON.stringify({ sub: id, role, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
    return `iecnet_session=${encoded}.${createHmac("sha256", secret).update(encoded).digest("base64url")}`;
  };
  await pool.query(`INSERT INTO users(id,username,name,role,password_hash,created_at,updated_at) VALUES
    ('http-admin','http-admin','HTTP Admin','ADMIN','unused',now(),now()),
    ('http-staff','http-staff','HTTP Staff','STAFF','unused',now(),now()),
    ('http-inactive','http-inactive','HTTP Inactive','ADMIN','unused',now(),now())`);
  await pool.query("UPDATE users SET is_active=false WHERE id='http-inactive'");
  await pool.query("INSERT INTO clients(id,name,code,created_at,updated_at) VALUES('http-client-2','HTTP Client Two','HTTP2',now(),now())");
  const child = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "dev", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: appRoot, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "development", SESSION_SECRET: secret, NEXT_TELEMETRY_DISABLED: "1", DB_POOL_MAX: "15" },
  });
  let logs = "";
  child.stdout?.on("data", data => { logs += data.toString(); });
  child.stderr?.on("data", data => { logs += data.toString(); });
  const request = async (url: string, method = "GET", body?: unknown, session: string | null = cookie("http-admin")) => {
    const result = await fetch(`http://127.0.0.1:${port}/api/contracts${url}`, {
      method, headers: { "Content-Type": "application/json", ...(session ? { Cookie: session } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(180000),
    });
    return { status: result.status, data: await result.json(), cacheControl: result.headers.get("cache-control") };
  };
  const optionsUrl = "/number-options?proposalDate=2035-06-01";
  const payload = (selectedSeqNo?: number) => ({ clientId: "client", proposalDate: "2035-06-01T00:00:00Z", serviceCode: "A", contractValue: 1000, paymentStatus: "UNPAID", status: "ACTIVE", ...(selectedSeqNo === undefined ? {} : { selectedSeqNo }) });
  try {
    const deadline = Date.now() + 120000;
    while (!logs.includes("Ready in")) {
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Next startup failed: ${logs.slice(-4000)}`);
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    for (const [session, status] of [[null, 401], [cookie("http-staff"), 403], [cookie("http-inactive"), 403], [cookie("missing"), 401]] as const) {
      assert.equal((await request(optionsUrl, "GET", undefined, session)).status, status);
      assert.equal((await request("", "POST", payload(), session)).status, status);
    }
    const beforeRead = (await pool.query("SELECT * FROM proposal_number_counters WHERE year=2035")).rows;
    const empty = await request(optionsUrl);
    assert.equal(empty.status, 200);
    assert.equal(empty.cacheControl, "no-store");
    assert.equal(empty.data.nextSeqNo, 1);
    assert.deepEqual((await pool.query("SELECT * FROM proposal_number_counters WHERE year=2035")).rows, beforeRead);
    for (const query of ["proposalDate=2035-02-30", "proposalDate=2035-06-01&limit=201", "proposalDate=2035-06-01&afterSeqNo=-1"]) {
      assert.equal((await request(`/number-options?${query}`)).status, 400);
    }
    console.log("PASS HTTP actual auth 401/403 including DB role and inactive user; options no-store/read-only; invalid query 400");
    const originals: { id: string; proposalNumber: string }[] = [];
    for (let n = 1; n <= 7; n++) {
      const result = await request("", "POST", { ...payload(), seqNo: 999, proposalNumber: "forged" });
      assert.equal(result.status, 201);
      assert.equal(result.data.seqNo, n);
      assert.match(result.data.proposalNumber, new RegExp(`^P\\.${String(n).padStart(3, "0")}/A/`));
      originals.push(result.data);
    }
    await pool.query("DELETE FROM contracts WHERE id=ANY($1::text[])", [[originals[1].id, originals[4].id]]);
    const voidResult = await request(`/${originals[2].id}`, "PUT", { status: "VOID" });
    assert.equal(voidResult.status, 200);
    assert.deepEqual((await request(optionsUrl)).data.items.map((item: { seqNo: number }) => item.seqNo), [2, 5, 8]);
    const pageOne = await request(`${optionsUrl}&limit=1`);
    assert.deepEqual(pageOne.data.items.map((item: { seqNo: number }) => item.seqNo), [2, 8]);
    assert.equal(pageOne.data.hasMore, true);
    const pageTwo = await request(`${optionsUrl}&afterSeqNo=${pageOne.data.nextAfterSeqNo}&limit=1`);
    assert.deepEqual(pageTwo.data.items.map((item: { seqNo: number }) => item.seqNo), [5, 8]);
    assert.equal(pageTwo.data.hasMore, false);
    const voidConflict = await request("", "POST", payload(3));
    assert.equal(voidConflict.status, 409);
    assert.equal(voidConflict.data.code, "PROPOSAL_SEQUENCE_CONFLICT");
    const concurrent = await Promise.all(Array.from({ length: 8 }, () => request("", "POST", payload(2))));
    assert.equal(concurrent.filter(item => item.status === 201).length, 1);
    assert.equal(concurrent.filter(item => item.status === 409 && item.data.code === "PROPOSAL_SEQUENCE_CONFLICT").length, 7);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM contracts WHERE proposal_number LIKE 'P.002/%/2035'")).rows[0].n, 1);
    assert.equal((await pool.query("SELECT last_seq FROM proposal_number_counters WHERE year=2035")).rows[0].last_seq, 7);
    const race = await Promise.all([request("", "POST", payload(8)), request("", "POST", payload())]);
    assert.ok(race.every(item => item.status === 201 || item.status === 409));
    assert.equal(new Set(race.filter(item => item.status === 201).map(item => item.data.seqNo)).size, race.filter(item => item.status === 201).length);
    console.log("PASS HTTP persistence, legacy fields ignored, explicit gap highwater unchanged, 8 concurrent POSTs one winner, auto/selected race");
    const originalNumber = originals[2].proposalNumber;
    const edited = await request(`/${originals[2].id}`, "PUT", { clientId: "http-client-2", contractTitle: "Edited VOID", selectedSeqNo: 5, seqNo: 5, proposalNumber: "forged" });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.clientId, "http-client-2");
    assert.equal(edited.data.proposalNumber, originalNumber);
    assert.equal(edited.data.seqNo, 3);
    assert.equal((await request(`/${originals[0].id}`, "PUT", { clientId: "http-client-2" })).status, 409);
    const invalid = await request("", "POST", payload(100));
    assert.equal(invalid.status, 400);
    assert.equal(invalid.data.code, "INVALID_PROPOSAL_SEQUENCE");
    const retry = await request("", "POST", payload(5));
    assert.equal(retry.status, 201);
    const saved = await request(`/${retry.data.id}`);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.seqNo, 5);
    assert.equal(saved.data.contractValue, "1000");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_logs WHERE entity_id=$1 AND action='CREATE'", [retry.data.id])).rows[0].n, 1);
    const persisted = (await pool.query("SELECT seq_no,proposal_number,engagement_no FROM contracts WHERE proposal_number LIKE '%/2035'")).rows;
    assert.equal(new Set(persisted.map(row => row.seq_no)).size, persisted.length);
    assert.equal(new Set(persisted.map(row => row.proposal_number)).size, persisted.length);
    assert.equal(new Set(persisted.map(row => row.engagement_no)).size, persisted.length);
    assert.deepEqual((await pool.query("SELECT * FROM contracts WHERE id=ANY($1::text[]) ORDER BY id", [history.map(row => row.id)])).rows, history);
    console.log("PASS HTTP VOID edit preserves numbering; ACTIVE client guard; invalid selection 400; explicit retry persistence/readback and CREATE audit");
  } catch (error) {
    console.error(logs.slice(-6000));
    throw error;
  } finally {
    // Kill only the server started by this fixture; never touch an owner's dev process.
    if (process.platform === "win32" && child.pid) {
      const { spawnSync } = await import("node:child_process");
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else child.kill("SIGTERM");
    await writeFile(path.join(fixtureRoot, "http-next.log"), logs);
  }
}
