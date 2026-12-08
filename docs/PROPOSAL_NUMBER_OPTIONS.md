# Kontrol nomor proposal: milestone

## Keputusan bisnis

- Nomor proposal tetap satu urutan per tahun WIB untuk semua client/service.
- Form baru menyediakan nomor kosong historis dan nomor berikutnya; default
  nomor berikutnya. Bukan otomatis mengambil celah terkecil.
- Semua kontrak yang masih ada, termasuk Void, memakai nomor tersebut.
  Nomor kontrak yang benar-benar dihapus boleh dipilih kembali.
- Risiko penggunaan ulang nomor yang sudah pernah beredar telah diterima Owner.
- Nomor/relasi kontrak existing tidak diubah atau dirapikan otomatis.

## M1: backend

Endpoint Admin read-only:

```text
GET /api/contracts/number-options?proposalDate=2026-12-08
GET /api/contracts/number-options?proposalDate=2026-12-08&afterSeqNo=100&limit=100
```

Respons mempunyai `year`, `nextSeqNo`, `items` (`seqNo`, `kind: GAP | NEXT`),
`hasMore`, dan `nextAfterSeqNo`. Cursor hanya untuk nomor kosong; pilihan NEXT
tetap disertakan pada setiap halaman. Jika batas integer tercapai,
`nextSeqNo` null tetapi celah yang masih ada tetap dapat dipilih.

GET tidak membuat counter atau mencadangkan nomor. Daftar hanya indikasi pada
saat dibaca; simpan wajib memvalidasi ulang dalam transaksi yang mengunci
counter tahun tersebut. Client yang membaca pilihan sama tidak dijamin berhasil
memakai nomor sama.

`POST /api/contracts` menerima `selectedSeqNo` opsional. Jika tidak dikirim,
perilaku existing tetap otomatis melanjutkan high-water mark. Field legacy
`seqNo` tetap diabaikan agar preview browser lama tidak menjadi pilihan manual.
Nomor lengkap tetap dibentuk server memakai tanggal, service, prefix dan
engagement existing, bukan nomor bebas dari browser.

Memilih celah tidak menurunkan counter. Misalnya high-water mark 007 dan
nomor 002 dipilih, next tetap 008. Jika 007 sudah dihapus, opsi GAP 007 boleh
dipilih tetapi NEXT tetap 008. Kontrak baru tanpa pilihan tetap mendapat 008.

Kesalahan pilihan memakai JSON `{ error, code }`: HTTP409 dengan code
`PROPOSAL_SEQUENCE_CONFLICT` jika nomor keburu terpakai; HTTP400 dengan
`INVALID_PROPOSAL_SEQUENCE` untuk nomor tidak valid atau melompati nomor NEXT.
Parameter tanggal/halaman invalid juga 400. M2 perlu mengenali konflik dan
memuat ulang opsi; jangan mengganti nomor pilihan diam-diam saat simpan gagal.

Tidak ada migration baru; membutuhkan tabel counter migration 0038 yang
sudah menjadi prasyarat allocator existing. M1 tidak menjalankan migration
atau menulis database Owner.

## M2: form Buat Kontrak

- Dropdown Nomor Proposal menampilkan GAP (nomor kosong) dan NEXT (nomor
  berikutnya), default NEXT. Muat nomor kosong lainnya mengambil halaman celah
  berikutnya tanpa menggandakan NEXT.
- Preview mengikuti pilihan nomor, client, service dan tanggal; engagement
  final tetap diputuskan server. Mengganti tanggal memuat ulang pilihan tahun
  WIB, mengabaikan respons lama, dan menahan simpan hingga pilihan valid.
- Loading/error/retry disediakan. Jika POST mengembalikan konflik409, isian
  form tidak dibuang: opsi dimuat ulang, default NEXT terbaru disertai pesan,
  dan user wajib memeriksa lalu menekan Simpan lagi. Tidak ada auto-submit.
- Form Edit mempertahankan nomor existing dan tidak memuat dropdown nomor.
  Guard submit ganda dan penutupan form saat menyimpan turut dipasang.
- Tidak ada migration baru atau perubahan data historis pada M2.

Uji manual pada development: buka Tambah Contract, periksa default nomor
berikutnya, pilih nomor kosong dan cek preview. Ganti tanggal/tahun lalu cek
opsi baru. Simpan dan buka Edit untuk memastikan nomor tetap. Uji dua user
memilih celah sama dijadwalkan M3 dengan database terisolasi.

Browser smoke tersedia melalui `pnpm test:proposal:browser`. Wajib gunakan
`PROPOSAL_TEST_BASE_URL` localhost terisolasi dengan DATABASE_URL dummy, sesi
test (SESSION_SECRET), serta Playwright/Chromium yang tersedia melalui
`PROPOSAL_TEST_PLAYWRIGHT` dan `PROPOSAL_TEST_CHROME`. Semua API di-mock;
hasil tes ini bukan bukti penyimpanan database atau otorisasi HTTP aktual.

Hasil M2: 7 skenario browser API-mocked lulus (default NEXT, pagination tanpa
duplikat NEXT, preview GAP, konflik menjaga isian tanpa auto-submit, retry
eksplisit dengan NEXT terbaru, error/retry opsi, dan edit mempertahankan nomor
tanpa GET opsi). Ditemukan dan diperbaiki event nilai kosong dari native-select
bridge saat opsi async dimuat; hanya nilai yang ada dalam opsi diterima.
Empat tes helper/validasi, type-check tanpa emit, lint halaman kontrak dan
diff-check juga lulus. Build produksi, HTTP/database aktual serta UAT tetap M3.

Catatan tooling lokal: pnpm menjalankan auto-install pada salinan test yang
memakai junction node_modules, sehingga dependency sempat tidak konsisten.
Dependency dipulihkan lewat frozen-lockfile install tanpa scripts; rerun tes
memakai entrypoint Node langsung. Tidak ada perubahan versi/lockfile, .env,
workspace config Owner, atau database. Hindari pnpm auto-install pada salinan
yang memakai junction dependency bersama.

## M3: verifikasi integrasi

Suite diperluas dengan `scripts/test-proposal-http.ts`, dipanggil opsional dari
suite PostgreSQL disposable. Next development dijalankan pada salinan tanpa
`.env`, DATABASE_URL diarahkan ke cluster sementara milik test, dan sesi fixture
diverifikasi terhadap user database sebenarnya. Tidak memakai mock untuk HTTP.

```powershell
$env:PROPOSAL_TEST_HTTP='1'
node --import tsx scripts/test-proposal-numbering.ts
```

Hasil: 8 kelompok PostgreSQL dan 3 kelompok HTTP aktual lulus (sekitar
39 request). Cakupan: auth 401/403 (termasuk user hilang/nonaktif), GET no-store
dan read-only, pagination, validasi 400, POST/readback/audit CREATE, 8 pemilih
celah sama (1 sukses dan 7 konflik 409), serta race otomatis/terpilih.
Edit VOID mempertahankan nomor dan guard perubahan client ACTIVE tetap 409.
Nomor urut, nomor lengkap dan engagement hasil baru unik; seluruh snapshot
kontrak sebelum HTTP tidak berubah. Server Next fixture dan cluster PG
dihentikan dalam finally. Tidak diperlukan perubahan logic bisnis pada M3.

Pengujian HTTP ini tidak mencakup form login (sesi test ditandatangani),
dan terpisah dari tes browser API-mocked. UAT/deploy tetap dilakukan Owner.

Verifikasi akhir M3:

- Build produksi berhasil di salinan tanpa `.env`, menggunakan DATABASE_URL
  dummy. Server development Owner dan `.next` workspace tidak dipakai build.
- 8 skenario browser API-mocked lulus pada `next start` hasil build produksi;
  tambahan pergantian tahun memastikan Simpan disabled selama opsi tahun baru
  dimuat lalu default NEXT mengikuti respons baru.
- 4 tes helper/validasi proposal, 64 tes regresi penomoran dokumen/OPE/Overtime,
  type-check root (termasuk script HTTP baru), lint file aplikasi yang berubah,
  dan diff-check lulus.
- Peringatan build existing: data Browserslist lama dan `<img>` pada halaman
  Letter. Tidak ada error build; tidak diubah karena di luar scope.
  Server produksi test juga merekomendasikan dependency opsional `sharp`;
  tidak ada dependency yang ditambah untuk request penomoran ini.
- M3 menambah tes/dokumentasi, tanpa perubahan logic aplikasi, migration baru,
  perbaikan otomatis data historis, atau deployment. Seluruh server/PG test
  yang dijalankan telah dihentikan.

Langkah rilis: pastikan migration 0038 allocator existing sudah terpasang,
jeda input kontrak saat deploy backend M1 dan frontend M2 bersama, kemudian
UAT Admin: buka form, periksa NEXT/GAP, pilih celah, cek preview, simpan dan
buka kembali. Uji dua sesi memilih nomor sama: satu sukses, lainnya mendapat
pesan konflik dan isian tetap tersimpan untuk dipilih ulang. Edit kontrak lama
harus mempertahankan nomor. Jangan memakai fixture test pada production.

## Uji M1

Jalankan `pnpm test:proposal:integration`. Script menggunakan cluster
PostgreSQL sementara baru dan tidak membaca `.env`; binaries PG18 Windows
default atau `PG_TEST_BIN` dapat disetel. Jangan mengubah script agar menulis
database Owner. Uji manual GET dapat dilakukan dengan sesi Admin pada
development; jangan POST fixture ke production.

Contoh hasil untuk tahun dengan nomor 001,003,004,006,007 dan counter007:
GAP002, GAP005, NEXT008. Membaca endpoint berkali-kali tidak menghabiskan nomor.
Nomor berubah hanya setelah transaksi create berhasil.

Hasil M1: suite PostgreSQL terisolasi lulus, termasuk contoh002/005/008,
GET tanpa counter tidak menulis data, pagination celah, Void terpakai,
8 request memilih nomor sama (1 berhasil,7 konflik), race otomatis/terpilih,
rollback pilihan, reuse setelah delete, high-water tidak turun, batas integer,
dan penomoran otomatis existing. Empat tes `pnpm test:proposal` untuk helper
API, bentuk respons, payload pilihan, tanggal dan validasi juga lulus.
Type-check tanpa emit, lint file yang berubah, dan diff-check lulus.
Pengujian HTTP auth/status aktual, dropdown,
reload konflik, dan build produksi dijadwalkan M3, bukan diklaim oleh tes unit.
