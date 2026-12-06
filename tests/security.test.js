const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const app = require('../server');
const config = require('../config');
const { getDb } = require('../db/database');
const { signUrl, verifyUrl } = require('../utils/signer');

describe('Security & GitHub-Readiness Tests', () => {
  let server;
  let baseUrl;
  const db = getDb();
  const testEmail = `sec_test_${Date.now()}@example.com`;
  let createdUserId = null;
  let createdOrderId = null;

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (createdOrderId) {
      db.prepare('DELETE FROM orders WHERE id = ?').run(createdOrderId);
    }
    if (createdUserId) {
      db.prepare('DELETE FROM user_library WHERE user_id = ?').run(createdUserId);
      db.prepare('DELETE FROM users WHERE id = ?').run(createdUserId);
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Migration public_id (nanoid 10 ký tự) đầy đủ & duy nhất cho toàn bộ books và chapters', () => {
    const books = db.prepare('SELECT id, public_id FROM books').all();
    assert.ok(books.length >= 30);
    const bookPids = new Set();
    for (const b of books) {
      assert.match(b.public_id, /^[0-9A-Za-z_-]{10}$/, `Book ${b.id} có public_id không hợp lệ: ${b.public_id}`);
      bookPids.add(b.public_id);
    }
    assert.equal(bookPids.size, books.length);

    const missingCh = db.prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE public_id IS NULL OR LENGTH(public_id) != 10').get().cnt;
    assert.equal(missingCh, 0);
  });

  it('2. HMAC-SHA256 signUrl / verifyUrl hoạt động chuẩn & chặn giả mạo / hết hạn', () => {
    const signed = signUrl('/books/abc1234567/chapters/xyz9876543/read', {
      userId: 'user-1',
      expiresInSec: 600
    });
    const urlObj = new URL(signed.url, 'http://example.local');
    const query = Object.fromEntries(urlObj.searchParams.entries());

    // Hợp lệ
    const ok = verifyUrl(urlObj.pathname, query);
    assert.equal(ok.valid, true);
    assert.equal(ok.uid, 'user-1');

    // Sai chữ ký
    const badSig = verifyUrl(urlObj.pathname, { ...query, sig: '0'.repeat(64) });
    assert.equal(badSig.valid, false);
    assert.equal(badSig.reason, 'INVALID_SIGNATURE');

    // Hết hạn
    const expired = verifyUrl(urlObj.pathname, { ...query, exp: String(Math.floor(Date.now() / 1000) - 10) });
    assert.equal(expired.valid, false);
    assert.equal(expired.reason, 'EXPIRED');
  });

  it('3. Helmet security headers bật, không lộ X-Powered-By, CORS chặn domain lạ, /api/public-config không lộ secret', async () => {
    const res = await fetch(`${baseUrl}/api/public-config`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

    const pub = await res.json();
    assert.equal('JWT_SECRET' in pub, false);
    assert.equal('SIGNING_SECRET' in pub, false);
    assert.equal('DB_PATH' in pub, false);

    // Chặn file .env và config.js
    const envRes = await fetch(`${baseUrl}/.env`);
    assert.equal(envRes.status, 403);
    const cfgRes = await fetch(`${baseUrl}/config.js`);
    assert.equal(cfgRes.status, 403);

    // CORS chặn origin lạ
    const corsBad = await fetch(`${baseUrl}/api/public-config`, {
      headers: { Origin: 'https://evil-attacker.example' }
    });
    assert.equal(corsBad.status, 403);
  });

  it('4. Auth backend hash mật khẩu bằng bcrypt & xác thực JWT', async () => {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Security Tester',
        email: testEmail,
        phone: '0909123456',
        password: 'StrongPassword#2026'
      })
    });
    assert.equal(regRes.status, 201);
    const regData = await regRes.json();
    assert.ok(regData.token);
    assert.match(regData.user.publicId, /^[0-9A-Za-z_-]{10}$/);
    assert.equal('password_hash' in regData.user, false);
    createdUserId = regData.user.id;

    // Kiểm tra trong SQLite: mật khẩu lưu dạng bcrypt hash, KHÔNG phải plaintext
    const dbUser = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(createdUserId);
    assert.notEqual(dbUser.password_hash, 'StrongPassword#2026');
    assert.ok(dbUser.password_hash.startsWith('$2'));
    assert.equal(bcrypt.compareSync('StrongPassword#2026', dbUser.password_hash), true);

    // /api/auth/me với JWT hợp lệ -> 200; không có token -> 401
    const meOk = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${regData.token}` }
    });
    assert.equal(meOk.status, 200);
    const meNo = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(meNo.status, 401);
  });

  it('5. Signed Reading URL: cấp link đọc Chương 1 (200), chặn Chương 3 chưa mua (403), chặn chữ ký sai (403)', async () => {
    const book = db.prepare("SELECT id, public_id FROM books WHERE slug = 'truyen-kieu'").get();
    assert.ok(book && book.public_id);

    // Chương 1 miễn phí -> cấp signedUrl -> đọc thành công (200)
    const signRes = await fetch(`${baseUrl}/books/${book.public_id}/chapters/1/sign`, {
      headers: { 'x-user-id': 'guest-sec' }
    });
    assert.equal(signRes.status, 200);
    const signData = await signRes.json();
    assert.ok(signData.signedUrl.includes('sig='));

    const readOk = await fetch(`${baseUrl}${signData.signedUrl}`);
    assert.equal(readOk.status, 200);
    const readJson = await readOk.json();
    assert.ok(readJson.wordCount > 1000);

    // Giả mạo chữ ký -> 403
    const tamperedUrl = signData.signedUrl.replace(/sig=[a-f0-9]+/, 'sig=' + 'a'.repeat(64));
    const readBad = await fetch(`${baseUrl}${tamperedUrl}`);
    assert.equal(readBad.status, 403);

    // Chương 3 chưa mua -> /sign trả 403
    const signLocked = await fetch(`${baseUrl}/books/${book.public_id}/chapters/3/sign`, {
      headers: { 'x-user-id': 'guest-sec' }
    });
    assert.equal(signLocked.status, 403);
  });

  it('6. Backend kiểm tra lại mã giảm giá & tổng tiền đơn hàng + public_id đơn hàng + mở khóa Ebook', async () => {
    const book = db.prepare("SELECT id, public_id, ebook_price FROM books WHERE slug = 'sherlock-holmes'").get();

    // Client cố tình gửi giá giả = 1đ (server phải bỏ qua và tính lại đúng từ DB!)
    const orderRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-id': createdUserId || 'guest-order' },
      body: JSON.stringify({
        items: [{ bookId: book.public_id, format: 'ebook', quantity: 99, price: 1 }],
        couponCode: 'WELCOME10',
        customerName: 'Buyer Test',
        customerEmail: testEmail,
        customerPhone: '0909123456',
        paymentMethod: 'bank_transfer'
      })
    });
    assert.equal(orderRes.status, 201);
    const orderData = await orderRes.json();
    createdOrderId = orderData.order.id;

    // Ebook luôn SL = 1, subtotal = ebook_price thật trong DB, discount = 10%, ship = 0
    const expectedDiscount = Math.round(book.ebook_price * 0.1);
    assert.match(orderData.order.publicId, /^[0-9A-Za-z_-]{10}$/);
    assert.equal(orderData.order.subtotal, book.ebook_price);
    assert.equal(orderData.order.discount, expectedDiscount);
    assert.equal(orderData.order.shippingFee, 0);
    assert.equal(orderData.order.total, book.ebook_price - expectedDiscount);

    // Xác nhận thanh toán -> mở khóa Ebook -> đọc được Chương 3 qua Signed URL
    const confirmRes = await fetch(`${baseUrl}/api/orders/${orderData.order.publicId}/confirm-paid`, {
      method: 'POST'
    });
    assert.equal(confirmRes.status, 200);

    const signCh3 = await fetch(`${baseUrl}/books/${book.public_id}/chapters/3/sign`, {
      headers: { 'x-user-id': createdUserId || 'guest-order' }
    });
    assert.equal(signCh3.status, 200);
    const s3 = await signCh3.json();
    const readCh3 = await fetch(`${baseUrl}${s3.signedUrl}`);
    assert.equal(readCh3.status, 200);
  });
});
