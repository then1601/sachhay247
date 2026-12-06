const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const config = require('./config');
const { getDb, generatePublicId } = require('./db/database');
const { signUrl, verifyUrl } = require('./utils/signer');

const app = express();
const db = getDb();

// ================= 1. BẢO MẬT CƠ BẢN (HELMET, CORS, BODY LIMIT) =================
app.disable('x-powered-by');

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: [
          "'self'",
          'data:',
          'https://img.vietqr.io',
          'https://www.gutenberg.org',
          'https://covers.openlibrary.org',
          'https://books.google.com'
        ],
        connectSrc: [
          "'self'",
          'https://gutendex.com',
          'https://www.googleapis.com',
          'https://openlibrary.org',
          'https://*.supabase.co'
        ]
      }
    },
    crossOriginResourcePolicy: { policy: 'same-origin' }
  })
);

app.use(
  cors({
    origin(origin, callback) {
      // Cho phép cùng origin (không có header Origin) hoặc domain nằm trong whitelist CORS_ORIGINS
      if (!origin || config.CORS_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error('CORS_NOT_ALLOWED'));
    },
    methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-user-id']
  })
);

app.use(express.json({ limit: '256kb' }));

// Xử lý lỗi CORS gọn gàng (trả 403 thay vì 500)
app.use((err, req, res, next) => {
  if (err && err.message === 'CORS_NOT_ALLOWED') {
    return res.status(403).json({ error: 'CORS_FORBIDDEN', message: 'Domain không được phép truy cập API.' });
  }
  return next(err);
});

// ================= 2. RATE LIMITERS (LOGIN / TÌM KIẾM / ĐỌC CHƯƠNG) =================
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: config.RATE_LIMIT_LOGIN_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'TOO_MANY_REQUESTS', message: 'Quá nhiều yêu cầu đăng nhập/đăng ký. Vui lòng thử lại sau.' }
});

const searchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.RATE_LIMIT_SEARCH_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'TOO_MANY_REQUESTS', message: 'Bạn đang tìm kiếm quá nhanh. Vui lòng thử lại sau ít phút.' }
});

const chapterLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.RATE_LIMIT_CHAPTER_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'TOO_MANY_REQUESTS', message: 'Vượt giới hạn tốc độ tải chương. Vui lòng chậm lại.' }
});

// ================= 3. HELPERS XÁC THỰC JWT & TRA CỨU DỮ LIỆU =================
function sanitizeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    publicId: u.public_id,
    name: u.name,
    email: u.email,
    phone: u.phone || '',
    address: u.address || '',
    createdAt: u.created_at
  };
}

function resolveRequestUser(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    try {
      const decoded = jwt.verify(token, config.JWT_SECRET);
      if (decoded && decoded.sub) {
        return { userId: decoded.sub, authenticated: true, payload: decoded };
      }
    } catch {
      return { userId: 'guest', authenticated: false, invalidToken: true };
    }
  }
  const fallback = req.headers['x-user-id'] || req.query.userId || 'guest';
  return { userId: String(fallback), authenticated: false };
}

function findBookByKey(bookKey) {
  return db
    .prepare('SELECT * FROM books WHERE public_id = ? OR id = ? OR slug = ?')
    .get(bookKey, bookKey, bookKey);
}

function formatBookRow(row, chaptersMeta = []) {
  return {
    id: row.id,
    publicId: row.public_id,
    slug: row.slug,
    title: row.title,
    author: row.author,
    category: row.category,
    publisher: row.publisher,
    publishYear: row.publish_year,
    pages: row.pages,
    rating: row.rating,
    reviewsCount: row.reviews_count,
    stock: row.stock,
    originalPhysicalPrice: row.original_physical_price,
    physicalPrice: row.physical_price,
    originalEbookPrice: row.original_ebook_price,
    ebookPrice: row.ebook_price,
    discountPercent: row.discount_percent,
    soldCount: row.sold_count,
    isFlashSale: Boolean(row.is_flash_sale),
    coverImage: row.cover_image,
    coverGradient: row.cover_gradient,
    shortDesc: row.short_desc,
    description: row.description,
    sourceUrl: row.source_url,
    license: row.license,
    chapterCount: row.chapter_count ?? chaptersMeta.length,
    chapters: chaptersMeta.map((ch) => ({
      id: ch.chapter_index,
      publicId: ch.public_id,
      index: ch.chapter_index,
      title: ch.title,
      isFree: Boolean(ch.is_free),
      wordCount: ch.word_count
    }))
  };
}

// Tính toán giỏ hàng & kiểm tra mã giảm giá hoàn toàn phía BACKEND
function computeOrderSummaryBackend(rawItems, rawCouponCode) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, status: 400, message: 'Giỏ hàng đang trống!' };
  }

  const detailedItems = [];
  let subtotal = 0;
  let physicalSubtotal = 0;
  let hasPhysical = false;
  let hasEbook = false;

  for (const item of rawItems) {
    const book = findBookByKey(String(item.bookId || item.publicId || ''));
    if (!book) {
      return { ok: false, status: 400, message: `Không tìm thấy sách: ${item.bookId}` };
    }
    const format = item.format === 'ebook' ? 'ebook' : 'physical';
    const qty = format === 'ebook' ? 1 : Math.max(1, Math.floor(Number(item.quantity) || 1));

    if (format === 'physical' && qty > book.stock) {
      return {
        ok: false,
        status: 400,
        message: `Sách "${book.title}" chỉ còn ${book.stock} cuốn trong kho.`
      };
    }

    const unitPrice = format === 'ebook' ? book.ebook_price : book.physical_price;
    const lineTotal = unitPrice * qty;
    subtotal += lineTotal;

    if (format === 'ebook') {
      hasEbook = true;
    } else {
      hasPhysical = true;
      physicalSubtotal += lineTotal;
    }

    detailedItems.push({
      bookId: book.id,
      bookPublicId: book.public_id,
      title: book.title,
      format,
      price: unitPrice,
      quantity: qty,
      lineTotal
    });
  }

  const onlyEbook = hasEbook && !hasPhysical;
  const baseShippingFee = hasPhysical ? (physicalSubtotal >= 300000 ? 0 : 30000) : 0;

  let discount = 0;
  let shippingDiscount = 0;
  let appliedCoupon = '';
  let couponMessage = '';

  const cleanCode = String(rawCouponCode || '').trim().toUpperCase();
  if (cleanCode) {
    const coupon = db
      .prepare('SELECT * FROM coupons WHERE code = ? AND is_active = 1')
      .get(cleanCode);
    if (!coupon) {
      return { ok: false, status: 400, message: 'Mã giảm giá không hợp lệ hoặc đã hết hạn!' };
    }
    appliedCoupon = coupon.code;
    if (coupon.type === 'percent') {
      discount = Math.round((subtotal * coupon.value) / 100);
      couponMessage = `Giảm ${coupon.value}%`;
    } else if (coupon.type === 'fixed') {
      if (subtotal < (coupon.min_subtotal || 0)) {
        return {
          ok: false,
          status: 400,
          message: `Mã ${coupon.code} yêu cầu đơn tối thiểu ${coupon.min_subtotal.toLocaleString('vi-VN')}đ.`
        };
      }
      discount = coupon.value;
      couponMessage = `Giảm ${coupon.value.toLocaleString('vi-VN')}đ`;
    } else if (coupon.type === 'freeship') {
      shippingDiscount = baseShippingFee;
      couponMessage = 'Miễn phí vận chuyển';
    }
  }

  const shippingFee = Math.max(0, baseShippingFee - shippingDiscount);
  const total = Math.max(0, subtotal - discount + shippingFee);

  return {
    ok: true,
    items: detailedItems,
    hasPhysical,
    hasEbook,
    onlyEbook,
    subtotal,
    shippingFee,
    discount,
    couponCode: appliedCoupon,
    couponMessage,
    total
  };
}

// ================= 4. PUBLIC CONFIG (CHỈ BIẾN CÔNG KHAI, KHÔNG SECRET) =================
app.get('/api/public-config', (req, res) => {
  res.json(config.PUBLIC_CONFIG);
});

// ================= 5. AUTH API (BCRYPT + JWT) =================
app.post('/api/auth/register', loginLimiter, (req, res) => {
  const { name, email, phone, password, address } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!name || !cleanEmail || !password || String(password).length < 6) {
    return res.status(400).json({
      ok: false,
      message: 'Vui lòng nhập đầy đủ họ tên, email và mật khẩu (tối thiểu 6 ký tự).'
    });
  }

  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
  if (exists) {
    return res.status(409).json({ ok: false, message: 'Email này đã được đăng ký. Vui lòng đăng nhập!' });
  }

  const id = 'usr_' + generatePublicId(10);
  const publicId = generatePublicId(10);
  const passwordHash = bcrypt.hashSync(String(password), 10);

  db.prepare(`
    INSERT INTO users (id, public_id, name, email, phone, address, password_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, publicId, String(name).trim(), cleanEmail, String(phone || '').trim(), String(address || '').trim(), passwordHash);

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const token = jwt.sign({ sub: user.id, pid: user.public_id, email: user.email }, config.JWT_SECRET, {
    expiresIn: config.JWT_EXPIRES_IN
  });

  return res.status(201).json({ ok: true, token, user: sanitizeUser(user) });
});

app.post('/api/auth/login', loginLimiter, (req, res) => {
  const { email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !password) {
    return res.status(400).json({ ok: false, message: 'Vui lòng nhập email và mật khẩu.' });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail);
  if (!user || !bcrypt.compareSync(String(password), user.password_hash)) {
    return res.status(401).json({ ok: false, message: 'Email hoặc mật khẩu không chính xác!' });
  }

  const token = jwt.sign({ sub: user.id, pid: user.public_id, email: user.email }, config.JWT_SECRET, {
    expiresIn: config.JWT_EXPIRES_IN
  });

  return res.json({ ok: true, token, user: sanitizeUser(user) });
});

app.get('/api/auth/me', (req, res) => {
  const auth = resolveRequestUser(req);
  if (!auth.authenticated) {
    return res.status(401).json({ ok: false, message: 'Chưa đăng nhập hoặc token hết hạn.' });
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(auth.userId);
  if (!user) return res.status(404).json({ ok: false, message: 'Không tìm thấy tài khoản.' });
  return res.json({ ok: true, user: sanitizeUser(user) });
});

// ================= 6. BOOKS & CHAPTERS API (PUBLIC_ID + SIGNED URL HMAC-SHA256) =================
app.get('/api/books', searchLimiter, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const rows = db
    .prepare(`
      SELECT b.*, (SELECT COUNT(*) FROM chapters c WHERE c.book_id = b.id) AS chapter_count
      FROM books b
      ORDER BY b.is_flash_sale DESC, b.reviews_count DESC
    `)
    .all();

  const filteredRows = q
    ? rows.filter((r) => `${r.title} ${r.author} ${r.category}`.toLowerCase().includes(q))
    : rows;

  const books = filteredRows.map((row) => {
    const chMeta = db
      .prepare(
        'SELECT public_id, chapter_index, title, is_free, word_count FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC'
      )
      .all(row.id);
    return formatBookRow(row, chMeta);
  });

  return res.json({ books, total: books.length });
});

app.get('/api/books/:id', searchLimiter, (req, res) => {
  const row = findBookByKey(req.params.id);
  if (!row) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Không tìm thấy sách.' });
  }
  const chMeta = db
    .prepare(
      'SELECT public_id, chapter_index, title, is_free, word_count FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC'
    )
    .all(row.id);
  return res.json({ book: formatBookRow(row, chMeta) });
});

// Cấp link đọc chương có chữ ký HMAC-SHA256 (hạn 10 phút) — chỉ cấp khi is_free hoặc đã sở hữu
function handleSignChapter(req, res) {
  const { userId } = resolveRequestUser(req);
  const book = findBookByKey(req.params.id);
  if (!book) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Không tìm thấy sách.' });
  }

  const chapterIdx = Number(req.params.index);
  const chapter = db
    .prepare(
      'SELECT public_id, chapter_index, title, is_free FROM chapters WHERE book_id = ? AND chapter_index = ?'
    )
    .get(book.id, chapterIdx);
  if (!chapter) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Không tìm thấy chương này.' });
  }

  const isOwned = Boolean(
    db.prepare('SELECT 1 AS ok FROM user_library WHERE user_id = ? AND book_id = ?').get(userId, book.id)
  );
  const isFree = Boolean(chapter.is_free);

  if (!isFree && !isOwned) {
    return res.status(403).json({
      error: 'FORBIDDEN',
      locked: true,
      message: 'Bạn chưa sở hữu Ebook này nên không thể lấy link đọc chương khóa.'
    });
  }

  const readPath = `/books/${book.public_id}/chapters/${chapter.public_id}/read`;
  const signed = signUrl(readPath, { userId, expiresInSec: config.SIGNED_URL_TTL_SECONDS });

  return res.json({
    ok: true,
    signedUrl: signed.url,
    expiresAt: signed.expiresAt,
    bookPublicId: book.public_id,
    chapterPublicId: chapter.public_id,
    index: chapter.chapter_index
  });
}

app.get('/books/:id/chapters/:index/sign', chapterLimiter, handleSignChapter);
app.get('/api/books/:id/chapters/:index/sign', chapterLimiter, handleSignChapter);

// Đọc nội dung chương qua URL đã ký HMAC-SHA256 (verifyUrl timingSafeEqual + vẫn kiểm tra quyền sở hữu ở server!)
app.get('/books/:bookPublicId/chapters/:chapterPublicId/read', chapterLimiter, (req, res) => {
  const verified = verifyUrl(req.path, req.query);
  if (!verified.valid) {
    return res.status(403).json({
      error: 'INVALID_SIGNED_URL',
      reason: verified.reason,
      locked: true,
      message:
        verified.reason === 'EXPIRED'
          ? 'Link đọc chương đã hết hạn (quá 10 phút). Vui lòng tải lại.'
          : 'Chữ ký link đọc chương không hợp lệ.'
    });
  }

  const book = db.prepare('SELECT id, public_id, title FROM books WHERE public_id = ?').get(req.params.bookPublicId);
  if (!book) return res.status(404).json({ error: 'NOT_FOUND', message: 'Không tìm thấy sách.' });

  const chapter = db
    .prepare(
      'SELECT public_id, chapter_index, title, content, word_count, is_free FROM chapters WHERE book_id = ? AND public_id = ?'
    )
    .get(book.id, req.params.chapterPublicId);
  if (!chapter) return res.status(404).json({ error: 'NOT_FOUND', message: 'Không tìm thấy chương.' });

  // Lớp bảo vệ thứ 2: vẫn kiểm tra quyền sở hữu ở server cho mọi API nội dung
  const isOwned = Boolean(
    db.prepare('SELECT 1 AS ok FROM user_library WHERE user_id = ? AND book_id = ?').get(verified.uid, book.id)
  );
  const isFree = Boolean(chapter.is_free);
  if (!isFree && !isOwned) {
    return res.status(403).json({
      error: 'FORBIDDEN',
      locked: true,
      message: 'Quyền truy cập chương bị từ chối.'
    });
  }

  const totalChapters = db.prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE book_id = ?').get(book.id).cnt;
  const paragraphs = String(chapter.content || '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  return res.json({
    bookId: book.id,
    bookPublicId: book.public_id,
    chapterPublicId: chapter.public_id,
    index: chapter.chapter_index,
    title: chapter.title,
    isFree,
    owned: isOwned,
    wordCount: chapter.word_count,
    totalChapters,
    content: paragraphs
  });
});

// Endpoint đọc chương trực tiếp (giữ tương thích + kiểm tra quyền ở server + trả kèm signedUrl)
function handleDirectChapter(req, res) {
  const { userId } = resolveRequestUser(req);
  const book = findBookByKey(req.params.id);
  if (!book) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Không tìm thấy sách.' });
  }

  const chapterIdx = Number(req.params.index);
  const chapter = db
    .prepare(
      'SELECT public_id, chapter_index, title, content, word_count, is_free FROM chapters WHERE book_id = ? AND chapter_index = ?'
    )
    .get(book.id, chapterIdx);
  if (!chapter) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Không tìm thấy chương này.' });
  }

  const totalChapters = db.prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE book_id = ?').get(book.id).cnt;
  const isOwned = Boolean(
    db.prepare('SELECT 1 AS ok FROM user_library WHERE user_id = ? AND book_id = ?').get(userId, book.id)
  );
  const isFree = Boolean(chapter.is_free);

  if (!isFree && !isOwned) {
    return res.status(403).json({
      error: 'FORBIDDEN',
      locked: true,
      bookId: book.id,
      bookPublicId: book.public_id,
      index: chapter.chapter_index,
      title: chapter.title,
      isFree: false,
      owned: false,
      totalChapters,
      message: 'Chương này bị khóa. Vui lòng mua Ebook để mở khóa toàn bộ nội dung.'
    });
  }

  const readPath = `/books/${book.public_id}/chapters/${chapter.public_id}/read`;
  const signed = signUrl(readPath, { userId, expiresInSec: config.SIGNED_URL_TTL_SECONDS });
  const paragraphs = String(chapter.content || '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  return res.json({
    bookId: book.id,
    bookPublicId: book.public_id,
    chapterPublicId: chapter.public_id,
    index: chapter.chapter_index,
    title: chapter.title,
    isFree,
    owned: isOwned,
    wordCount: chapter.word_count,
    totalChapters,
    signedUrl: signed.url,
    content: paragraphs
  });
}

app.get('/books/:id/chapters/:index', chapterLimiter, handleDirectChapter);
app.get('/api/books/:id/chapters/:index', chapterLimiter, handleDirectChapter);

// ================= 7. ORDERS & COUPON VALIDATION Ở BACKEND =================
app.post('/api/coupons/validate', (req, res) => {
  const { items, couponCode } = req.body || {};
  const result = computeOrderSummaryBackend(items, couponCode);
  if (!result.ok) {
    return res.status(result.status || 400).json({ ok: false, message: result.message });
  }
  return res.json(result);
});

app.post('/api/orders', (req, res) => {
  const { userId } = resolveRequestUser(req);
  const {
    items,
    couponCode,
    customerName,
    customerEmail,
    customerPhone,
    shippingAddress,
    note,
    paymentMethod
  } = req.body || {};

  if (!customerName || !customerEmail || !customerPhone) {
    return res.status(400).json({ ok: false, message: 'Vui lòng nhập đầy đủ thông tin người nhận.' });
  }

  // Tính lại 100% giá, giảm giá, phí ship và tổng tiền ở backend (không tin tổng tiền từ client)
  const calc = computeOrderSummaryBackend(items, couponCode);
  if (!calc.ok) {
    return res.status(calc.status || 400).json({ ok: false, message: calc.message });
  }

  const method = paymentMethod === 'cod' ? 'cod' : 'bank_transfer';
  if (calc.onlyEbook && method === 'cod') {
    return res.status(400).json({
      ok: false,
      message: 'Đơn hàng chỉ có Ebook không hỗ trợ COD. Vui lòng chọn Chuyển khoản ngân hàng!'
    });
  }

  const orderPublicId = generatePublicId(10);
  const orderId = 'DH_' + orderPublicId;
  const isCOD = method === 'cod';
  const finalAddress = calc.hasPhysical
    ? String(shippingAddress || '').trim()
    : 'Kích hoạt trực tuyến trong Tủ sách (Ebook)';

  db.prepare(`
    INSERT INTO orders (
      id, public_id, user_id, customer_name, customer_email, customer_phone,
      shipping_address, note, has_physical, has_ebook, subtotal, shipping_fee,
      discount, coupon_code, total, payment_method, payment_status, order_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    orderId,
    orderPublicId,
    userId,
    String(customerName).trim(),
    String(customerEmail).trim(),
    String(customerPhone).trim(),
    finalAddress,
    String(note || '').trim(),
    calc.hasPhysical ? 1 : 0,
    calc.hasEbook ? 1 : 0,
    calc.subtotal,
    calc.shippingFee,
    calc.discount,
    calc.couponCode,
    calc.total,
    method,
    isCOD ? 'cod_unpaid' : 'awaiting_transfer',
    isCOD ? 'shipping' : 'awaiting_payment'
  );

  const insertItem = db.prepare(`
    INSERT INTO order_items (order_id, book_id, title, format, price, quantity)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const it of calc.items) {
    insertItem.run(orderId, it.bookId, it.title, it.format, it.price, it.quantity);
  }

  return res.status(201).json({
    ok: true,
    order: {
      id: orderId,
      publicId: orderPublicId,
      userId,
      items: calc.items,
      subtotal: calc.subtotal,
      shippingFee: calc.shippingFee,
      discount: calc.discount,
      couponCode: calc.couponCode,
      total: calc.total,
      paymentMethod: method,
      paymentStatus: isCOD ? 'cod_unpaid' : 'awaiting_transfer',
      orderStatus: isCOD ? 'shipping' : 'awaiting_payment'
    }
  });
});

app.post('/api/orders/:orderKey/confirm-paid', (req, res) => {
  const orderKey = req.params.orderKey;
  const order = db
    .prepare('SELECT * FROM orders WHERE public_id = ? OR id = ?')
    .get(orderKey, orderKey);
  if (!order) {
    return res.status(404).json({ ok: false, message: 'Không tìm thấy đơn hàng.' });
  }

  const nextStatus = order.has_physical && order.payment_method !== 'cod' ? 'shipping_paid' : 'completed';
  db.prepare(`
    UPDATE orders SET payment_status = 'paid', order_status = ?, paid_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(nextStatus, order.id);

  const ebookItems = db
    .prepare("SELECT book_id FROM order_items WHERE order_id = ? AND format = 'ebook'")
    .all(order.id);
  const unlockStmt = db.prepare('INSERT OR IGNORE INTO user_library (user_id, book_id) VALUES (?, ?)');
  for (const row of ebookItems) {
    unlockStmt.run(order.user_id, row.book_id);
  }

  return res.json({
    ok: true,
    orderPublicId: order.public_id,
    unlockedCount: ebookItems.length
  });
});

app.get('/api/orders', (req, res) => {
  const { userId } = resolveRequestUser(req);
  const orders = db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId);
  return res.json({ orders });
});

// ================= 8. READING PROGRESS & USER LIBRARY =================
app.get('/api/reading-progress/:bookId', (req, res) => {
  const { userId } = resolveRequestUser(req);
  const book = findBookByKey(req.params.bookId);
  const targetId = book ? book.id : req.params.bookId;
  const row = db
    .prepare('SELECT chapter_index, scroll_position FROM reading_progress WHERE user_id = ? AND book_id = ?')
    .get(userId, targetId);
  return res.json({
    bookId: targetId,
    chapterIndex: row ? row.chapter_index : 1,
    scrollPosition: row ? row.scroll_position : 0
  });
});

app.put('/api/reading-progress/:bookId', (req, res) => {
  const { userId } = resolveRequestUser(req);
  const book = findBookByKey(req.params.bookId);
  const targetId = book ? book.id : req.params.bookId;
  const chapterIndex = Math.max(1, Number(req.body?.chapterIndex) || 1);
  const scrollPosition = Math.max(0, Math.round(Number(req.body?.scrollPosition) || 0));

  db.prepare(`
    INSERT INTO reading_progress (user_id, book_id, chapter_index, scroll_position, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, book_id) DO UPDATE SET
      chapter_index = excluded.chapter_index,
      scroll_position = excluded.scroll_position,
      updated_at = CURRENT_TIMESTAMP
  `).run(userId, targetId, chapterIndex, scrollPosition);

  return res.json({ ok: true, bookId: targetId, chapterIndex, scrollPosition });
});

app.get('/api/library', (req, res) => {
  const { userId } = resolveRequestUser(req);
  const rows = db.prepare('SELECT book_id FROM user_library WHERE user_id = ?').all(userId);
  return res.json({ userId, bookIds: rows.map((r) => r.book_id) });
});

app.post('/api/library/unlock', (req, res) => {
  const { userId } = resolveRequestUser(req);
  const bookIds = Array.isArray(req.body?.bookIds) ? req.body.bookIds : [];
  const stmt = db.prepare('INSERT OR IGNORE INTO user_library (user_id, book_id) VALUES (?, ?)');
  for (const key of bookIds) {
    const book = findBookByKey(String(key));
    if (book) stmt.run(userId, book.id);
  }
  const rows = db.prepare('SELECT book_id FROM user_library WHERE user_id = ?').all(userId);
  return res.json({ ok: true, bookIds: rows.map((r) => r.book_id) });
});

// ================= 9. CHẶN FILE NHẠY CẢM & PHỤC VỤ FILE TĨNH =================
const BLOCKED_PREFIXES = ['/data', '/db', '/scripts', '/utils', '/tests', '/supabase', '/node_modules'];
const BLOCKED_FILES = ['/server.js', '/config.js', '/.env', '/.env.example', '/package.json', '/package-lock.json', '/seed-list.json'];

app.use((req, res, next) => {
  const p = req.path.toLowerCase();
  if (
    BLOCKED_FILES.includes(p) ||
    p.startsWith('/.env') ||
    p.endsWith('.db') ||
    p.endsWith('.sqlite') ||
    BLOCKED_PREFIXES.some((pre) => p === pre || p.startsWith(pre + '/'))
  ) {
    return res.status(403).send('Forbidden');
  }
  return next();
});

// Phục vụ thư mục ảnh bìa từ config (không hardcode)
app.use(config.COVERS_PUBLIC_PATH, express.static(config.COVERS_DIR, { maxAge: '7d' }));

// Phục vụ các file HTML, CSS, JS công khai
app.use(
  express.static(config.ROOT_DIR, {
    index: 'index.html',
    dotfiles: 'deny'
  })
);

if (require.main === module) {
  app.listen(config.PORT, () => {
    console.log(`SáchHay247 server đang chạy tại ${config.BASE_URL}`);
  });
}

module.exports = app;
