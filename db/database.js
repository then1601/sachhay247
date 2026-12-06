const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');

const DB_PATH = config.DB_PATH;
const NANOID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-';

let dbInstance = null;

function generatePublicId(length = 10) {
  const bytes = crypto.randomBytes(length);
  let id = '';
  for (let i = 0; i < length; i++) {
    id += NANOID_ALPHABET[bytes[i] & 63];
  }
  return id;
}

function columnExists(db, tableName, columnName) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  return cols.some((c) => c.name === columnName);
}

function getDb() {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  dbInstance = new DatabaseSync(DB_PATH);
  dbInstance.exec('PRAGMA busy_timeout = 5000;');
  dbInstance.exec('PRAGMA journal_mode = WAL;');
  dbInstance.exec('PRAGMA foreign_keys = ON;');
  initSchemaAndMigrations(dbInstance);
  return dbInstance;
}

function initSchemaAndMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      public_id TEXT UNIQUE,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      author TEXT NOT NULL,
      category TEXT NOT NULL,
      publisher TEXT DEFAULT 'Public Domain',
      publish_year INTEGER DEFAULT 1900,
      pages INTEGER DEFAULT 250,
      rating REAL DEFAULT 4.5,
      reviews_count INTEGER DEFAULT 100,
      stock INTEGER DEFAULT 30,
      original_physical_price INTEGER NOT NULL,
      physical_price INTEGER NOT NULL,
      original_ebook_price INTEGER NOT NULL,
      ebook_price INTEGER NOT NULL,
      discount_percent INTEGER DEFAULT 20,
      sold_count INTEGER DEFAULT 50,
      is_flash_sale INTEGER DEFAULT 0,
      cover_image TEXT DEFAULT '',
      cover_gradient TEXT DEFAULT 'linear-gradient(135deg, #475C32 0%, #7C9461 100%)',
      short_desc TEXT DEFAULT '',
      description TEXT DEFAULT '',
      source_url TEXT NOT NULL,
      license TEXT NOT NULL DEFAULT 'Public Domain',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS chapters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      public_id TEXT UNIQUE,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      chapter_index INTEGER NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      word_count INTEGER DEFAULT 0,
      is_free INTEGER NOT NULL DEFAULT 0,
      UNIQUE (book_id, chapter_index)
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      public_id TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      phone TEXT DEFAULT '',
      address TEXT DEFAULT '',
      password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS coupons (
      code TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('percent', 'fixed', 'freeship')),
      value INTEGER NOT NULL,
      min_subtotal INTEGER DEFAULT 0,
      description TEXT DEFAULT '',
      is_active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      public_id TEXT UNIQUE NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'guest',
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      shipping_address TEXT DEFAULT '',
      note TEXT DEFAULT '',
      has_physical INTEGER DEFAULT 0,
      has_ebook INTEGER DEFAULT 0,
      subtotal INTEGER NOT NULL,
      shipping_fee INTEGER DEFAULT 0,
      discount INTEGER DEFAULT 0,
      coupon_code TEXT DEFAULT '',
      total INTEGER NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('bank_transfer', 'cod')),
      payment_status TEXT NOT NULL DEFAULT 'awaiting_transfer',
      order_status TEXT NOT NULL DEFAULT 'awaiting_payment',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      paid_at TEXT
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      book_id TEXT NOT NULL REFERENCES books(id),
      title TEXT NOT NULL,
      format TEXT NOT NULL CHECK (format IN ('ebook', 'physical')),
      price INTEGER NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS user_library (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      unlocked_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, book_id)
    );

    CREATE TABLE IF NOT EXISTS reading_progress (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      chapter_index INTEGER NOT NULL DEFAULT 1,
      scroll_position INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, book_id)
    );
  `);

  // Migration giữ nguyên dữ liệu cũ: thêm cột public_id cho books, chapters, orders nếu chưa có
  if (!columnExists(db, 'books', 'public_id')) {
    db.exec('ALTER TABLE books ADD COLUMN public_id TEXT;');
  }
  if (!columnExists(db, 'chapters', 'public_id')) {
    db.exec('ALTER TABLE chapters ADD COLUMN public_id TEXT;');
  }
  if (!columnExists(db, 'orders', 'public_id')) {
    db.exec('ALTER TABLE orders ADD COLUMN public_id TEXT;');
  }

  // Backfill public_id (nanoid 10 ký tự) cho toàn bộ bản ghi cũ còn trống
  const booksMissingPid = db.prepare("SELECT id FROM books WHERE public_id IS NULL OR public_id = ''").all();
  const updateBookPid = db.prepare('UPDATE books SET public_id = ? WHERE id = ?');
  for (const row of booksMissingPid) {
    updateBookPid.run(generatePublicId(10), row.id);
  }

  const chaptersMissingPid = db.prepare("SELECT id FROM chapters WHERE public_id IS NULL OR public_id = ''").all();
  const updateChapPid = db.prepare('UPDATE chapters SET public_id = ? WHERE id = ?');
  for (const row of chaptersMissingPid) {
    updateChapPid.run(generatePublicId(10), row.id);
  }

  const ordersMissingPid = db.prepare("SELECT id FROM orders WHERE public_id IS NULL OR public_id = ''").all();
  const updateOrderPid = db.prepare('UPDATE orders SET public_id = ? WHERE id = ?');
  for (const row of ordersMissingPid) {
    updateOrderPid.run(generatePublicId(10), row.id);
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_books_public_id ON books(public_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chapters_public_id ON chapters(public_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_public_id ON orders(public_id);
    CREATE INDEX IF NOT EXISTS idx_books_slug ON books(slug);
    CREATE INDEX IF NOT EXISTS idx_books_category ON books(category);
    CREATE INDEX IF NOT EXISTS idx_chapters_book_idx ON chapters(book_id, chapter_index);
    CREATE INDEX IF NOT EXISTS idx_user_library_user ON user_library(user_id, book_id);
    CREATE INDEX IF NOT EXISTS idx_reading_progress_user ON reading_progress(user_id, book_id);
  `);

  // Seed mã giảm giá chuẩn ở backend (idempotent)
  const upsertCoupon = db.prepare(`
    INSERT OR IGNORE INTO coupons (code, type, value, min_subtotal, description, is_active)
    VALUES (?, ?, ?, ?, ?, 1)
  `);
  upsertCoupon.run('WELCOME10', 'percent', 10, 0, 'Giảm 10% tổng giá trị sản phẩm');
  upsertCoupon.run('SACH20', 'fixed', 20000, 100000, 'Giảm 20.000đ cho đơn từ 100.000đ');
  upsertCoupon.run('FREESHIP', 'freeship', 30000, 0, 'Miễn phí vận chuyển cho đơn sách giấy');

  // Seed tài khoản demo (hash bcrypt chuẩn) nếu chưa có
  const demoExists = db.prepare('SELECT id FROM users WHERE email = ?').get('demo@student.edu.vn');
  if (!demoExists) {
    const hash = bcrypt.hashSync('123456', 10);
    db.prepare(`
      INSERT OR REPLACE INTO users (id, public_id, name, email, phone, address, password_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      'user-demo',
      generatePublicId(10),
      'Sinh Viên Thử Nghiệm (Tài khoản Demo)',
      'demo@student.edu.vn',
      '0900000000',
      'Khuôn viên trường học (Địa chỉ minh họa)',
      hash
    );
  }
}

module.exports = {
  getDb,
  DB_PATH,
  generatePublicId
};
