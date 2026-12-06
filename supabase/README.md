# Hướng dẫn kết nối Database Supabase cho SáchHay247

Thư mục `supabase/` chứa sẵn toàn bộ cấu trúc bảng PostgreSQL và dữ liệu 20 đầu sách (kèm mục lục chương và mã giảm giá).

## Các bước cài đặt (3 phút)

1. **Tạo Project trên Supabase**: Truy cập [supabase.com](https://supabase.com) và tạo một project mới.
2. **Tạo bảng (Schema)**:
   - Mở **SQL Editor** → **New Query**.
   - Copy toàn bộ nội dung file `supabase/schema.sql` và bấm **Run**.
   - Lưu ý: Cột `is_free` của bảng `chapters` được cố định ở tầng Database (`chapter_number <= 2`), đảm bảo luôn chỉ cho phép đọc thử 2 chương đầu.
3. **Nạp dữ liệu mẫu (Seed)**:
   - Mở một Query mới trong **SQL Editor**.
   - Copy toàn bộ nội dung file `supabase/seed.sql` và bấm **Run** để nạp 20 đầu sách, chương đọc thử/bản quyền và mã giảm giá.
4. **Kết nối vào Website**:
   - Vào **Project Settings → API** trên Supabase, lấy **Project URL** và **anon public key**.
   - Mở file `js/supabase-config.js` và dán vào `URL` và `ANON_KEY`.
   - Khi chưa cấu hình key, website vẫn hoạt động hoàn toàn bình thường nhờ dữ liệu cục bộ (`js/data.js` + `localStorage`).
