const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { getDb } = require('../db/database');

const ROOT = path.resolve(__dirname, '..');

function createAppSandbox() {
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };

  const docEl = { attributes: {}, setAttribute(k, v) { this.attributes[k] = v; } };
  const document = {
    documentElement: docEl,
    body: { appendChild() {}, classList: { add() {}, remove() {} } },
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({
      id: '',
      className: '',
      innerHTML: '',
      style: {},
      setAttribute() {},
      appendChild() {},
      remove() {}
    })
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Set,
    Array,
    Number,
    String,
    Boolean,
    Object,
    RegExp,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    localStorage,
    document,
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch: async () => ({ ok: false, status: 503 })
  };
  sandbox.window = sandbox;
  sandbox.window.location = { protocol: 'file:', search: '', href: '' };
  sandbox.window.scrollY = 0;
  sandbox.window.addEventListener = () => {};

  const dataSrc = fs.readFileSync(path.join(ROOT, 'js', 'data.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');

  vm.createContext(sandbox);
  vm.runInContext(dataSrc, sandbox, { filename: 'js/data.js' });
  vm.runInContext(appSrc, sandbox, { filename: 'js/app.js' });

  return { App: sandbox.window.App, localStorage, sandbox };
}

describe('Unit Tests — Nghiệp vụ SáchHay247 (js/app.js)', () => {
  let App;

  beforeEach(() => {
    ({ App } = createAppSandbox());
  });

  it('normalizeText chuẩn hóa tiếng Việt không dấu chính xác', () => {
    assert.equal(App.normalizeText('Đắc Nhân Tâm'), 'dac nhan tam');
    assert.equal(App.normalizeText('  Kiêu Hãnh & Định Kiến  '), 'kieu hanh & dinh kien');
    assert.equal(App.normalizeText('Truyện Kiều'), 'truyen kieu');
  });

  it('formatCurrency định dạng tiền VNĐ chuẩn', () => {
    assert.match(App.formatCurrency(55000), /^55[.,]000đ$/);
    assert.equal(App.formatCurrency(0), '0đ');
  });

  it('cố định đọc thử đúng 2 chương/trang đầu (isChapterFree & canReadChapter)', () => {
    assert.equal(App.FREE_PREVIEW_CHAPTERS, 2);
    assert.equal(App.isChapterFree(0), true);
    assert.equal(App.isChapterFree(1), true);
    assert.equal(App.isChapterFree(2), false);
    assert.equal(App.isChapterFree(5), false);

    // Chưa sở hữu ebook -> chỉ đọc được index 0 và 1
    assert.equal(App.canReadChapter('pg-1661', 0), true);
    assert.equal(App.canReadChapter('pg-1661', 1), true);
    assert.equal(App.canReadChapter('pg-1661', 2), false);
  });

  it('searchBooksLocal tìm kiếm không dấu theo tên, tác giả, thể loại', () => {
    const res1 = App.searchBooksLocal('kieu hanh');
    assert.ok(res1.some((b) => b.id === 'pg-1342'));

    const res2 = App.searchBooksLocal('nam cao');
    assert.ok(res2.some((b) => b.id === 'vn-chi-pheo'));

    const res3 = App.searchBooksLocal('sherlock', 'Trinh thám - Phiêu lưu');
    assert.ok(res3.length >= 1 && res3.every((b) => b.category === 'Trinh thám - Phiêu lưu'));
  });

  it('Auth: Đăng ký, chống trùng email, đăng nhập đúng/sai mật khẩu', () => {
    const reg = App.registerUser({
      name: 'Trần Test',
      email: 'test@example.com',
      phone: '0901234567',
      password: 'secret123',
      address: 'Hà Nội'
    });
    assert.equal(reg.ok, true);
    assert.equal(App.getCurrentUser().email, 'test@example.com');

    // Đăng ký trùng email phải thất bại
    const dup = App.registerUser({
      name: 'Trần Test 2',
      email: 'TEST@example.com',
      phone: '0901234567',
      password: 'secret123'
    });
    assert.equal(dup.ok, false);

    // Sai mật khẩu
    const badLogin = App.loginUser('test@example.com', 'wrongpass');
    assert.equal(badLogin.ok, false);

    // Đúng mật khẩu tài khoản Demo
    const demoLogin = App.loginUser('demo@student.edu.vn', '123456');
    assert.equal(demoLogin.ok, true);
    assert.equal(App.hasOwnedEbook('pg-1342'), true);
  });

  it('Giỏ hàng: Ebook cố định SL=1, không mua trùng, không mua Ebook đã sở hữu', () => {
    const add1 = App.addToCart('pg-1661', 'ebook', 1);
    assert.equal(add1.ok, true);

    // Thêm trùng Ebook -> bị chặn
    const addDup = App.addToCart('pg-1661', 'ebook', 1);
    assert.equal(addDup.ok, false);
    assert.equal(addDup.duplicateEbook, true);

    // Cập nhật SL Ebook lên 5 vẫn giữ cố định 1
    App.updateCartItemQty('pg-1661', 'ebook', 5);
    assert.equal(App.getCartSummary().items[0].quantity, 1);

    // Đăng nhập tài khoản demo đã sở hữu pg-1342 -> không cho mua lại Ebook này
    App.loginUser('demo@student.edu.vn', '123456');
    const ownedRes = App.addToCart('pg-1342', 'ebook', 1);
    assert.equal(ownedRes.ok, false);
    assert.equal(ownedRes.owned, true);
  });

  it('Giỏ hàng & Voucher: tính phí ship thông minh và giảm giá WELCOME10 / SACH20 / FREESHIP', () => {
    // Đơn chỉ Ebook -> phí ship 0đ
    App.addToCart('pg-1661', 'ebook', 1);
    let sum = App.getCartSummary();
    assert.equal(sum.onlyEbook, true);
    assert.equal(sum.shippingFee, 0);

    // Thêm 1 sách giấy (< 300k) -> phí ship 30.000đ
    App.clearCart();
    App.addToCart('pg-1661', 'physical', 1); // 116.000đ
    sum = App.getCartSummary();
    assert.equal(sum.shippingFee, 30000);

    // Áp dụng FREESHIP -> phí ship 0đ
    App.applyCouponCode('FREESHIP');
    sum = App.getCartSummary();
    assert.equal(sum.shippingFee, 0);

    // Áp dụng WELCOME10 (-10%)
    App.applyCouponCode('WELCOME10');
    sum = App.getCartSummary();
    assert.equal(sum.discountAmount, Math.round(sum.subtotal * 0.1));

    // Áp dụng SACH20 (-20.000đ cho đơn >= 100.000đ)
    App.applyCouponCode('SACH20');
    sum = App.getCartSummary();
    assert.equal(sum.discountAmount, 20000);

    // Mua 3 cuốn sách giấy (>= 300.000đ) -> tự động miễn phí ship
    App.removeCouponCode();
    App.updateCartItemQty('pg-1661', 'physical', 3);
    sum = App.getCartSummary();
    assert.equal(sum.shippingFee, 0);
  });

  it('Đơn hàng: Chặn COD cho đơn chỉ Ebook; xác nhận chuyển khoản tự mở khóa Ebook', () => {
    App.addToCart('pg-1661', 'ebook', 1);

    // Đơn chỉ Ebook không được chọn COD
    const codRes = App.createOrder({
      customerName: 'Test User',
      customerEmail: 'u@test.vn',
      customerPhone: '0912345678',
      shippingAddress: '',
      paymentMethod: 'cod'
    });
    assert.equal(codRes.ok, false);

    // Chọn chuyển khoản ngân hàng -> thành công, trạng thái awaiting_transfer
    const bankRes = App.createOrder({
      customerName: 'Test User',
      customerEmail: 'u@test.vn',
      customerPhone: '0912345678',
      shippingAddress: '',
      paymentMethod: 'bank_transfer'
    });
    assert.equal(bankRes.ok, true);
    assert.equal(bankRes.order.paymentStatus, 'awaiting_transfer');
    assert.equal(App.hasOwnedEbook('pg-1661'), false);

    // Xác nhận thanh toán -> mở khóa Ebook trong Tủ sách
    const paidRes = App.confirmOrderPaid(bankRes.order.id);
    assert.equal(paidRes.ok, true);
    assert.equal(paidRes.unlockedCount, 1);
    assert.equal(App.hasOwnedEbook('pg-1661'), true);
    assert.equal(App.canReadChapter('pg-1661', 2), true);
  });

  it('Lưu & khôi phục tiến độ đọc (chương + vị trí cuộn)', () => {
    App.saveReadingProgress('pg-1661', 2, 480);
    const state = App.getReadingState('pg-1661');
    assert.equal(state.chapterIndex, 2);
    assert.equal(state.scrollPosition, 480);
  });

  it('Static Host Fallback (GitHub Pages / Live Server trả 404/405): registerUserAsync & loginUserAsync tự fallback mượt mà', async () => {
    const { sandbox } = createAppSandbox();
    sandbox.window.location = {
      protocol: 'https:',
      hostname: 'then1601.github.io',
      port: '',
      search: '',
      href: 'https://then1601.github.io/sachhay247/auth.html'
    };
    sandbox.fetch = async () => ({
      ok: false,
      status: 405,
      headers: { get: () => 'text/html' },
      json: async () => { throw new Error('Not JSON'); }
    });

    const reg = await sandbox.window.App.registerUserAsync({
      name: 'Static User',
      email: 'static@gmail.com',
      phone: '0901112222',
      password: 'password123',
      address: 'TP.HCM'
    });
    assert.equal(reg.ok, true);
    assert.equal(reg.user.email, 'static@gmail.com');

    const login = await sandbox.window.App.loginUserAsync('static@gmail.com', 'password123');
    assert.equal(login.ok, true);
    assert.equal(login.user.name, 'Static User');
  });
});

describe('Unit Tests — Toàn vẹn Database SQLite (data/sachhay247.db)', () => {
  const db = getDb();

  it('Database có đủ 35 đầu sách với source_url và license Public Domain', () => {
    const books = db.prepare('SELECT id, slug, cover_image, source_url, license, ebook_price, physical_price, stock, rating FROM books').all();
    assert.ok(books.length >= 30, `Kỳ vọng >= 30 sách, thực tế ${books.length}`);
    for (const b of books) {
      assert.equal(b.license, 'Public Domain');
      assert.ok(b.source_url && b.source_url.startsWith('http'), `Thiếu source_url cho ${b.slug}`);
      assert.ok(b.ebook_price >= 29000 && b.ebook_price <= 99000 && b.ebook_price % 1000 === 0);
      assert.ok(b.physical_price > b.ebook_price);
      assert.ok(b.stock >= 10 && b.stock <= 100);
      assert.ok(b.rating >= 4.0 && b.rating <= 4.9);
      if (b.cover_image) {
        assert.ok(b.cover_image.startsWith('/public/covers/'), `Ảnh bìa phải là đường dẫn local: ${b.cover_image}`);
        const diskPath = path.join(ROOT, b.cover_image);
        assert.ok(fs.existsSync(diskPath), `File bìa không tồn tại trên ổ cứng: ${diskPath}`);
      }
    }
  });

  it('Quy tắc is_free trong bảng chapters cố định đúng Chương 1-2 miễn phí, Chương 3+ bị khóa', () => {
    const badFree = db.prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE chapter_index <= 2 AND is_free != 1').get().cnt;
    const badLocked = db.prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE chapter_index >= 3 AND is_free != 0').get().cnt;
    assert.equal(badFree, 0);
    assert.equal(badLocked, 0);
  });
});
