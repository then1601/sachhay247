const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const { getDb } = require('../db/database');

const TEST_GUEST = 'autotest-guest-3000';
const TEST_BUYER = 'autotest-buyer-3000';

describe('Integration & E2E Tests — Express Server API', () => {
  let server = null;
  let BASE_URL = process.env.TEST_BASE_URL || '';

  before(async () => {
    if (!BASE_URL) {
      await new Promise((resolve) => {
        server = app.listen(0, () => {
          BASE_URL = `http://127.0.0.1:${server.address().port}`;
          resolve();
        });
      });
    }
  });

  after(async () => {
    // Dọn sạch dữ liệu test khỏi SQLite để không ảnh hưởng DB thực tế
    const db = getDb();
    db.prepare('DELETE FROM user_library WHERE user_id IN (?, ?)').run(TEST_GUEST, TEST_BUYER);
    db.prepare('DELETE FROM reading_progress WHERE user_id IN (?, ?)').run(TEST_GUEST, TEST_BUYER);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('Tất cả các trang HTML & tài nguyên tĩnh trả về HTTP 200', async () => {
    const routes = [
      '/',
      '/index.html',
      '/info.html',
      '/book-detail.html',
      '/reader.html',
      '/cart.html',
      '/checkout.html',
      '/library.html',
      '/auth.html',
      '/css/style.css',
      '/js/data.js',
      '/js/supabase-config.js',
      '/js/app.js'
    ];

    for (const route of routes) {
      const res = await fetch(`${BASE_URL}${route}`);
      assert.equal(res.status, 200, `Route ${route} phải trả 200, nhận được ${res.status}`);
    }
  });

  it('Chặn truy cập các file nhạy cảm (DB, server.js, scripts) bằng HTTP 403', async () => {
    const forbidden = [
      '/data/sachhay247.db',
      '/server.js',
      '/db/database.js',
      '/scripts/seed.js'
    ];
    for (const route of forbidden) {
      const res = await fetch(`${BASE_URL}${route}`);
      assert.equal(res.status, 403, `Route nhạy cảm ${route} phải trả 403, nhận được ${res.status}`);
    }
  });

  it('Phục vụ ảnh bìa cục bộ từ /public/covers/ hợp lệ (không hotlink)', async () => {
    const res = await fetch(`${BASE_URL}/public/covers/pride-and-prejudice.jpg`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /^image\//);
    const buf = await res.arrayBuffer();
    assert.ok(buf.byteLength > 1500, 'File ảnh bìa phải > 1500 bytes');
  });

  it('GET /api/books trả danh sách sách và KHÔNG lộ nội dung chương', async () => {
    const res = await fetch(`${BASE_URL}/api/books`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.books) && data.books.length >= 30);

    for (const b of data.books) {
      assert.ok(b.id && b.slug && b.title);
      for (const ch of b.chapters || []) {
        assert.equal('content' in ch, false, `GET /api/books không được trả content của ${b.slug}`);
      }
    }
  });

  it('GET /api/books/:id trả chi tiết sách + mục lục không kèm content; sách không tồn tại trả 404', async () => {
    const res = await fetch(`${BASE_URL}/api/books/truyen-kieu`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.book.slug, 'truyen-kieu');
    assert.ok(data.book.chapters.length >= 10);
    for (const ch of data.book.chapters) {
      assert.equal('content' in ch, false);
    }

    const res404 = await fetch(`${BASE_URL}/api/books/khong-ton-tai-xyz`);
    assert.equal(res404.status, 404);
  });

  it('GET /books/:id/chapters/:index — Mở thử 3 sách: Ch1 > 1000 từ (200), Ch2 (200), Ch3 bị khóa ở server (403 không lộ content)', async () => {
    const booksToCheck = ['truyen-kieu', 'pride-and-prejudice', 'sherlock-holmes'];

    for (const slug of booksToCheck) {
      // Chương 1 miễn phí & > 1000 từ
      const r1 = await fetch(`${BASE_URL}/books/${slug}/chapters/1`, {
        headers: { 'x-user-id': TEST_GUEST }
      });
      assert.equal(r1.status, 200, `[${slug}] Chương 1 phải trả 200`);
      const d1 = await r1.json();
      assert.equal(d1.isFree, true);
      assert.ok(d1.wordCount > 1000, `[${slug}] Chương 1 phải > 1000 từ, thực tế ${d1.wordCount}`);
      assert.ok(Array.isArray(d1.content) && d1.content.length > 0);

      // Chương 2 miễn phí
      const r2 = await fetch(`${BASE_URL}/books/${slug}/chapters/2`, {
        headers: { 'x-user-id': TEST_GUEST }
      });
      assert.equal(r2.status, 200, `[${slug}] Chương 2 phải trả 200`);
      const d2 = await r2.json();
      assert.equal(d2.isFree, true);
      assert.ok(Array.isArray(d2.content) && d2.content.length > 0);

      // Chương 3 bị khóa phía server -> HTTP 403 & KHÔNG có field content
      const r3 = await fetch(`${BASE_URL}/books/${slug}/chapters/3`, {
        headers: { 'x-user-id': TEST_GUEST }
      });
      assert.equal(r3.status, 403, `[${slug}] Chương 3 chưa mua phải trả 403`);
      const d3 = await r3.json();
      assert.equal(d3.locked, true);
      assert.equal('content' in d3, false, `[${slug}] HTTP 403 KHÔNG ĐƯỢC trả content`);
    }

    // Chương không tồn tại -> 404
    const r404 = await fetch(`${BASE_URL}/books/truyen-kieu/chapters/9999`, {
      headers: { 'x-user-id': TEST_GUEST }
    });
    assert.equal(r404.status, 404);
  });

  it('POST /api/library/unlock mở khóa Ebook cho user -> đọc được Chương 3 (HTTP 200) nhưng user khác vẫn bị 403', async () => {
    const unlockRes = await fetch(`${BASE_URL}/api/library/unlock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': TEST_BUYER
      },
      body: JSON.stringify({ bookIds: ['sherlock-holmes'] })
    });
    assert.equal(unlockRes.status, 200);

    // User đã mua đọc được Chương 3
    const rBuyer = await fetch(`${BASE_URL}/books/sherlock-holmes/chapters/3`, {
      headers: { 'x-user-id': TEST_BUYER }
    });
    assert.equal(rBuyer.status, 200);
    const dBuyer = await rBuyer.json();
    assert.equal(dBuyer.owned, true);
    assert.ok(Array.isArray(dBuyer.content) && dBuyer.content.length > 0);

    // GET /api/library xác nhận sở hữu
    const libRes = await fetch(`${BASE_URL}/api/library`, {
      headers: { 'x-user-id': TEST_BUYER }
    });
    const libData = await libRes.json();
    assert.ok(libData.bookIds.includes('sherlock-holmes'));

    // User khách chưa mua vẫn bị 403
    const rGuest = await fetch(`${BASE_URL}/books/sherlock-holmes/chapters/3`, {
      headers: { 'x-user-id': TEST_GUEST }
    });
    assert.equal(rGuest.status, 403);
  });

  it('GET/PUT /api/reading-progress/:bookId lưu và tách biệt vị trí đọc (chương + vị trí cuộn) theo từng user', async () => {
    const put1 = await fetch(`${BASE_URL}/api/reading-progress/pride-and-prejudice`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-user-id': TEST_GUEST },
      body: JSON.stringify({ chapterIndex: 2, scrollPosition: 785 })
    });
    assert.equal(put1.status, 200);

    const get1 = await fetch(`${BASE_URL}/api/reading-progress/pride-and-prejudice`, {
      headers: { 'x-user-id': TEST_GUEST }
    });
    const p1 = await get1.json();
    assert.equal(p1.chapterIndex, 2);
    assert.equal(p1.scrollPosition, 785);

    // User khác chưa đọc phải nhận mặc định chapter 1, scroll 0
    const get2 = await fetch(`${BASE_URL}/api/reading-progress/pride-and-prejudice`, {
      headers: { 'x-user-id': TEST_BUYER }
    });
    const p2 = await get2.json();
    assert.equal(p2.chapterIndex, 1);
    assert.equal(p2.scrollPosition, 0);
  });
});
