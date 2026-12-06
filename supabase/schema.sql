-- ============================================================================
-- SáchHay247 - Supabase PostgreSQL Database Schema
-- Chạy file này trong Supabase Dashboard -> SQL Editor -> New Query
-- ============================================================================

-- 1. Bảng Sách (books)
CREATE TABLE IF NOT EXISTS public.books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  category TEXT NOT NULL,
  publisher TEXT DEFAULT 'NXB Tổng Hợp',
  publish_year INT DEFAULT 2025,
  pages INT DEFAULT 300,
  rating NUMERIC(2, 1) DEFAULT 4.8,
  reviews_count INT DEFAULT 0,
  stock INT DEFAULT 25,
  original_physical_price INT NOT NULL,
  physical_price INT NOT NULL,
  original_ebook_price INT NOT NULL,
  ebook_price INT NOT NULL,
  discount_percent INT DEFAULT 0,
  sold_count INT DEFAULT 0,
  is_flash_sale BOOLEAN DEFAULT FALSE,
  cover_image TEXT DEFAULT '',
  cover_gradient TEXT DEFAULT 'linear-gradient(135deg, #1e3a8a 0%, #3b82f6 100%)',
  short_desc TEXT DEFAULT '',
  description TEXT DEFAULT '',
  slug TEXT UNIQUE,
  source_url TEXT DEFAULT '',
  license TEXT DEFAULT 'Public Domain',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Bảng Chương sách (chapters) - Cố định đọc thử 2 chương đầu (chapter_number <= 2)
CREATE TABLE IF NOT EXISTS public.chapters (
  id SERIAL PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  chapter_number INT NOT NULL,
  title TEXT NOT NULL,
  is_free BOOLEAN GENERATED ALWAYS AS (chapter_number <= 2) STORED,
  content JSONB NOT NULL DEFAULT '[]'::jsonb,
  UNIQUE (book_id, chapter_number)
);

-- 3. Bảng Mã giảm giá (coupons)
CREATE TABLE IF NOT EXISTS public.coupons (
  code TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('percent', 'fixed', 'freeship')),
  value INT NOT NULL,
  min_subtotal INT DEFAULT 0,
  description TEXT DEFAULT '',
  is_active BOOLEAN DEFAULT TRUE
);

-- 4. Bảng Hồ sơ người dùng (profiles)
CREATE TABLE IF NOT EXISTS public.profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  phone TEXT DEFAULT '',
  address TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. Bảng Đơn hàng (orders)
CREATE TABLE IF NOT EXISTS public.orders (
  id TEXT PRIMARY KEY,
  user_id TEXT DEFAULT 'guest',
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  shipping_address TEXT DEFAULT '',
  note TEXT DEFAULT '',
  has_physical BOOLEAN DEFAULT FALSE,
  has_ebook BOOLEAN DEFAULT FALSE,
  subtotal INT NOT NULL,
  shipping_fee INT DEFAULT 0,
  discount INT DEFAULT 0,
  total INT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('bank_transfer', 'cod')),
  payment_status TEXT NOT NULL DEFAULT 'awaiting_transfer',
  order_status TEXT NOT NULL DEFAULT 'awaiting_payment',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);

-- 6. Bảng Chi tiết đơn hàng (order_items)
CREATE TABLE IF NOT EXISTS public.order_items (
  id SERIAL PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  book_id TEXT NOT NULL REFERENCES public.books(id),
  title TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('ebook', 'physical')),
  price INT NOT NULL,
  quantity INT NOT NULL DEFAULT 1
);

-- 7. Bảng Tủ sách Ebook đã sở hữu (user_ebooks)
CREATE TABLE IF NOT EXISTS public.user_ebooks (
  id SERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  book_id TEXT NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  unlocked_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (user_id, book_id)
);

-- 8. Bảng Tiến độ đọc sách (reading_progress)
CREATE TABLE IF NOT EXISTS public.reading_progress (
  id SERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  book_id TEXT NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  chapter_number INT NOT NULL DEFAULT 1,
  scroll_position INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (user_id, book_id)
);

-- Indexes tối ưu truy vấn tìm kiếm & lọc
CREATE INDEX IF NOT EXISTS idx_books_category ON public.books(category);
CREATE INDEX IF NOT EXISTS idx_books_flash_sale ON public.books(is_flash_sale);
CREATE INDEX IF NOT EXISTS idx_chapters_book_id ON public.chapters(book_id, chapter_number);
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON public.orders(user_id);
CREATE INDEX IF NOT EXISTS idx_user_ebooks_user_id ON public.user_ebooks(user_id);

-- ============================================================================
-- Bật Row Level Security (RLS) & Policies cơ bản cho web tĩnh (anon key)
-- Lưu ý: Khi triển khai production có Supabase Auth, hãy siết lại auth.uid()
-- ============================================================================
ALTER TABLE public.books ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_ebooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_progress ENABLE ROW LEVEL SECURITY;

-- Cho phép mọi người đọc danh mục sách, chương và mã giảm giá
DROP POLICY IF EXISTS "Public read books" ON public.books;
CREATE POLICY "Public read books" ON public.books FOR SELECT USING (true);

DROP POLICY IF EXISTS "Public read chapters" ON public.chapters;
CREATE POLICY "Public read chapters" ON public.chapters FOR SELECT USING (true);

DROP POLICY IF EXISTS "Public read coupons" ON public.coupons;
CREATE POLICY "Public read coupons" ON public.coupons FOR SELECT USING (is_active = true);

-- Cho phép tạo & cập nhật đơn hàng, tủ sách, tiến độ đọc từ ứng dụng web
DROP POLICY IF EXISTS "Allow orders read/write" ON public.orders;
CREATE POLICY "Allow orders read/write" ON public.orders FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow order_items read/write" ON public.order_items;
CREATE POLICY "Allow order_items read/write" ON public.order_items FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow user_ebooks read/write" ON public.user_ebooks;
CREATE POLICY "Allow user_ebooks read/write" ON public.user_ebooks FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow reading_progress read/write" ON public.reading_progress;
CREATE POLICY "Allow reading_progress read/write" ON public.reading_progress FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow profiles read/write" ON public.profiles;
CREATE POLICY "Allow profiles read/write" ON public.profiles FOR ALL USING (true) WITH CHECK (true);
