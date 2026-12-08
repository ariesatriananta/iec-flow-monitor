/** API-mocked browser smoke; isolated localhost only, never writes to a database. */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const base = process.env.PROPOSAL_TEST_BASE_URL;
if (!base || !['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('Use an isolated localhost app with a dummy DATABASE_URL');
const { chromium } = process.env.PROPOSAL_TEST_PLAYWRIGHT ? await import(pathToFileURL(process.env.PROPOSAL_TEST_PLAYWRIGHT).href) : await import('playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.PROPOSAL_TEST_CHROME, timeout: 60000 });
const now = '2026-12-08T00:00:00Z';
const user = { id: 'mock-admin', name: 'Mock Admin', role: 'ADMIN', username: 'mock', isActive: true };
const client = { id: 'c1', name: 'Client Test', code: 'TEST', isActive: true, createdAt: now, updatedAt: now };
const contract = { id: 'ct1', proposalDate: now, clientId: client.id, client, serviceCode: 'A', engagementNo: 1, seqNo: 7, proposalNumber: 'P.007/A/AP.2137-1/XII/2026', contractValue: 100000, status: 'ACTIVE', paymentStatus: 'UNPAID', createdAt: now, updatedAt: now };
let conflict = true;
let failOptions = false;
let optionCalls = 0;
let posts = [];
let checks = 0;
let releaseOptions;
let holdOptions = false;
let overrideNext;
const optionYears = [];
const errors = [];
const unexpected = [];
const pass = name => { console.log(`PASS ${name}`); checks++; };
let debugPage;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1080 }, serviceWorkers: 'block' });
  const payload = Buffer.from(JSON.stringify({ sub: user.id, role: 'ADMIN', exp: Math.floor(Date.now()/1000)+3600 })).toString('base64url');
  const signature = createHmac('sha256', process.env.SESSION_SECRET ?? 'proposal-options-test-only').update(payload).digest('base64url');
  await context.addCookies([{ name: 'iecnet_session', value: `${payload}.${signature}`, url: base }]);
  await context.route('**/api/**', async route => {
    const request = route.request(); const url = new URL(request.url());
    const json = (body, status=200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/api/auth/me') return json(user);
    if (url.pathname === '/api/notifications') return json({ items: [], unreadCount: 0, total: 0, hasMore: false });
    if (url.pathname === '/api/clients') return json([client]);
    if (url.pathname === '/api/contracts/number-options') {
      optionCalls++;
      if (failOptions) return json({ error: 'Simulasi gagal memuat nomor' }, 500);
      const year = Number(new Intl.DateTimeFormat('en', {timeZone:'Asia/Jakarta',year:'numeric'}).format(new Date(url.searchParams.get('proposalDate'))));
      optionYears.push(year);
      if (holdOptions) await new Promise(resolve => { releaseOptions=resolve; });
      const more = url.searchParams.has('afterSeqNo');
      const next = overrideNext ?? (posts.length ? 9 : 8);
      return json({ year, nextSeqNo: next, items: [...(more ? [{seqNo:5,kind:'GAP'}] : conflict ? [{seqNo:2,kind:'GAP'}] : []), {seqNo:next,kind:'NEXT'}], hasMore: !more, nextAfterSeqNo: !more ? 2 : null });
    }
    if (url.pathname === '/api/contracts' && request.method() === 'GET') return json([contract]);
    if (url.pathname === '/api/contracts' && request.method() === 'POST') {
      const body = request.postDataJSON(); posts.push(body);
      if (conflict) { conflict=false; return json({ error:'Nomor proposal sudah digunakan. Muat ulang pilihan nomor dan pilih nomor lain.', code:'PROPOSAL_SEQUENCE_CONFLICT' },409); }
      return json({...contract,...body,id:'new',proposalNumber:`P.${String(body.selectedSeqNo).padStart(3,'0')}/A/AP.2137-2/XII/2026`},201);
    }
    if (url.pathname === '/api/contracts/ct1' && request.method() === 'PUT') return json({...contract,...request.postDataJSON()});
    unexpected.push(`${request.method()} ${url.pathname}`); return json({error:'Unexpected mock API'},500);
  });
  const page = await context.newPage(); debugPage=page; page.setDefaultTimeout(20000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/contracts`,{timeout:120000,waitUntil:'domcontentloaded'});
  console.log('Loaded isolated contracts page');
  await page.getByRole('button',{name:'Tambah Contract',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:/^(Tambah Contract Baru|Edit Contract)$/});
  await dialog.getByRole('heading',{name:'Tambah Contract Baru'}).waitFor();
  // Stable IDs are assigned by the form rather than asserting visual-only text.
  const numbers = dialog.locator('#proposal-sequence');
  await numbers.waitFor();
  await page.waitForFunction(() => document.querySelector('#proposal-sequence')?.textContent.includes('008'));
  pass('new form loads options and defaults to next number');
  await dialog.getByRole('button',{name:'Muat nomor kosong lainnya'}).click();
  await numbers.click();
  await page.getByRole('option',{name:/P\.005/}).waitFor();
  assert.equal(await page.getByRole('option',{name:/P\.008/}).count(),1);
  await page.keyboard.press('Escape');
  pass('pagination retains gaps and includes next number only once');
  await numbers.click();
  await page.getByRole('option',{name:/P\.002/}).click();
  await dialog.locator('#client').click(); await page.getByPlaceholder('Cari nama atau kode client...').fill('Client Test');
  await page.getByRole('option',{name:/Client Test/}).click();
  await dialog.getByLabel('Judul Kontrak',{exact:false}).fill('Keep after conflict');
  await dialog.getByLabel('Nilai Kontrak',{exact:false}).fill('100000');
  assert.ok((await dialog.innerText()).includes('P.002/A/'));
  pass('gap selection updates complete preview');
  await dialog.getByRole('button',{name:'Buat Contract',exact:true}).click();
  await page.getByText(/Nomor pilihan sudah dipakai/).first().waitFor();
  assert.equal(posts.length,1); assert.equal(posts[0].selectedSeqNo,2); assert.equal(posts[0].seqNo,undefined);
  assert.equal(await dialog.getByLabel('Judul Kontrak',{exact:false}).inputValue(),'Keep after conflict');
  assert.ok(await dialog.isVisible());
  pass('conflict refreshes choices without discarding fields or automatically resubmitting');
  await page.waitForFunction(() => document.querySelector('#proposal-sequence')?.textContent.includes('009'));
  await dialog.getByRole('button',{name:'Buat Contract',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(posts.length,2); assert.equal(posts[1].selectedSeqNo,9);
  pass('user explicitly retries with refreshed next number');
  failOptions=true;
  await page.getByRole('button',{name:'Tambah Contract',exact:true}).click();
  await dialog.getByText(/Gagal memuat pilihan nomor/).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Buat Contract',exact:true}).isDisabled(),true);
  failOptions=false;
  await dialog.getByRole('button',{name:/Coba lagi/i}).click();
  await page.waitForFunction(() => document.querySelector('#proposal-sequence')?.textContent.includes('009'));
  pass('options failure blocks save and retry restores selection');
  const previousYear = optionYears.at(-1);
  holdOptions=true; overrideNext=21;
  await dialog.getByRole('button',{name:/^\d{2}\/\d{2}\/\d{4}$/}).click();
  for(let month=0;month<12;month++) await page.getByRole('button',{name:'Go to next month'}).click();
  await page.locator('.rdp button').filter({hasText:/^15$/}).click();
  await page.waitForFunction(() => document.querySelector('#proposal-sequence')?.hasAttribute('disabled'));
  assert.equal(await dialog.getByRole('button',{name:'Buat Contract',exact:true}).isDisabled(),true);
  // The calendar intentionally stays open; close it without leaving the form.
  await page.keyboard.press('Escape');
  for(let attempt=0;!releaseOptions && attempt<100;attempt++) await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(optionYears.at(-1),previousYear+1);
  assert.ok(releaseOptions); holdOptions=false; releaseOptions();
  await page.waitForFunction(() => document.querySelector('#proposal-sequence')?.textContent.includes('021'));
  assert.ok((await dialog.innerText()).includes(`Pilihan tahun ${previousYear+1}`));
  pass('changing proposal year blocks save until new-year options finish loading');
  await dialog.getByRole('button',{name:'Batal',exact:true}).click();
  const beforeEdit = optionCalls;
  await page.getByRole('row').filter({hasText:contract.proposalNumber}).getByRole('button').last().click();
  await page.getByRole('menuitem',{name:'Edit',exact:true}).click();
  await dialog.getByRole('heading',{name:'Edit Contract',exact:true}).waitFor();
  assert.equal(await dialog.locator('#proposal-sequence').count(),0);
  assert.ok((await dialog.innerText()).includes(contract.proposalNumber));
  assert.equal(optionCalls,beforeEdit);
  await dialog.getByRole('button',{name:'Batal',exact:true}).click();
  pass('editing preserves existing number and does not load number choices');
  assert.deepEqual(errors,[]); assert.deepEqual(unexpected,[]);
  assert.ok(optionCalls>=4);
  console.log(`SUCCESS ${checks} UI scenarios, mocked APIs only; no database writes`);
} catch(error) {
  console.error('Mock-only diagnostic', {optionCalls,unexpected,errors});
  if (debugPage) {
    console.error((await debugPage.locator('body').innerText()).slice(-7000));
    console.error(await debugPage.locator('#proposal-sequence').evaluate(el=>el.outerHTML).catch(()=>''));
  }
  throw error;
} finally { await browser.close(); }
