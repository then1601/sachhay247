// ============================================================================
// Cấu hình công khai phía Client (KHÔNG chứa secret)
// Tự động đọc biến công khai (tiền tố VITE_) từ /api/public-config trên server.
// ============================================================================
window.SUPABASE_CONFIG = {
  URL: '',
  ANON_KEY: ''
};

if (typeof window !== 'undefined' && window.location && window.location.protocol !== 'file:') {
  fetch('/api/public-config')
    .then((r) => (r.ok ? r.json() : null))
    .then((cfg) => {
      if (!cfg) return;
      window.PUBLIC_APP_CONFIG = cfg;
      if (cfg.SUPABASE_URL) window.SUPABASE_CONFIG.URL = cfg.SUPABASE_URL;
      if (cfg.SUPABASE_ANON_KEY) window.SUPABASE_CONFIG.ANON_KEY = cfg.SUPABASE_ANON_KEY;
    })
    .catch(() => {});
}

(function () {
  function isConfigured() {
    return Boolean(
      window.SUPABASE_CONFIG &&
      window.SUPABASE_CONFIG.URL &&
      window.SUPABASE_CONFIG.ANON_KEY &&
      window.SUPABASE_CONFIG.URL.startsWith('http')
    );
  }

  function getHeaders(extra = {}) {
    return {
      apikey: window.SUPABASE_CONFIG.ANON_KEY,
      Authorization: `Bearer ${window.SUPABASE_CONFIG.ANON_KEY}`,
      'Content-Type': 'application/json',
      ...extra
    };
  }

  async function request(path, options = {}) {
    if (!isConfigured()) return null;
    const baseUrl = window.SUPABASE_CONFIG.URL.replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/rest/v1/${path}`, {
      ...options,
      headers: getHeaders(options.headers || {})
    });
    if (!res.ok) {
      throw new Error(`Supabase API Error ${res.status}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  // Chuyển bản ghi Supabase -> format chuẩn của SáchHay247 (cố định đọc thử 2 chương đầu)
  function mapBookFromDB(row) {
    const rawChapters = Array.isArray(row.chapters) ? row.chapters : [];
    const sortedChapters = [...rawChapters]
      .sort((a, b) => (a.chapter_number || a.id) - (b.chapter_number || b.id))
      .map((ch, idx) => ({
        id: ch.chapter_number || idx + 1,
        title: ch.title,
        isFree: idx < 2, // Cố định chỉ mở miễn phí 2 chương đầu
        content: Array.isArray(ch.content) ? ch.content : [String(ch.content || '')]
      }));

    return {
      id: row.id,
      title: row.title,
      author: row.author,
      category: row.category,
      publisher: row.publisher || 'NXB Tổng Hợp',
      publishYear: row.publish_year || 2025,
      pages: row.pages || 300,
      rating: Number(row.rating || 4.8),
      reviewsCount: Number(row.reviews_count || 0),
      stock: Number(row.stock || 20),
      originalPhysicalPrice: Number(row.original_physical_price || row.physical_price),
      physicalPrice: Number(row.physical_price),
      originalEbookPrice: Number(row.original_ebook_price || row.ebook_price),
      ebookPrice: Number(row.ebook_price),
      discountPercent: Number(row.discount_percent || 0),
      soldCount: Number(row.sold_count || 0),
      isFlashSale: Boolean(row.is_flash_sale),
      coverImage: row.cover_image || '',
      coverGradient:
        row.cover_gradient || 'linear-gradient(135deg, #1e3a8a 0%, #3b82f6 100%)',
      shortDesc: row.short_desc || '',
      description: row.description || '',
      chapters: sortedChapters
    };
  }

  async function fetchBooks() {
    if (!isConfigured()) return null;
    try {
      const rows = await request('books?select=*,chapters(*)&order=created_at.asc');
      if (!Array.isArray(rows) || rows.length === 0) return null;
      return rows.map(mapBookFromDB);
    } catch (err) {
      console.warn('[SupabaseService] Không thể tải sách từ Supabase, dùng dữ liệu cục bộ:', err.message);
      return null;
    }
  }

  async function fetchCoupons() {
    if (!isConfigured()) return null;
    try {
      const rows = await request('coupons?select=*&is_active=eq.true');
      if (!Array.isArray(rows)) return null;
      const map = {};
      rows.forEach((c) => {
        map[c.code] = {
          code: c.code,
          type: c.type,
          value: Number(c.value),
          minSubtotal: Number(c.min_subtotal || 0),
          desc: c.description || ''
        };
      });
      return map;
    } catch (err) {
      return null;
    }
  }

  async function syncOrder(order) {
    if (!isConfigured() || !order) return false;
    try {
      await request('orders', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify({
          id: order.id,
          user_id: order.userId || 'guest',
          customer_name: order.customerName,
          customer_email: order.customerEmail,
          customer_phone: order.customerPhone,
          shipping_address: order.shippingAddress,
          note: order.note || '',
          has_physical: Boolean(order.hasPhysical),
          has_ebook: Boolean(order.hasEbook),
          subtotal: order.subtotal,
          shipping_fee: order.shippingFee,
          discount: order.discount || 0,
          total: order.total,
          payment_method: order.paymentMethod,
          payment_status: order.paymentStatus,
          order_status: order.orderStatus,
          created_at: order.createdAt,
          paid_at: order.paidAt || null
        })
      });

      if (Array.isArray(order.items) && order.items.length > 0) {
        await request('order_items', {
          method: 'POST',
          body: JSON.stringify(
            order.items.map((i) => ({
              order_id: order.id,
              book_id: i.bookId,
              title: i.title,
              format: i.format,
              price: i.price,
              quantity: i.quantity
            }))
          )
        });
      }
      return true;
    } catch (err) {
      console.warn('[SupabaseService] Lỗi đồng bộ đơn hàng:', err.message);
      return false;
    }
  }

  async function syncUnlockedEbooks(userId, bookIds) {
    if (!isConfigured() || !Array.isArray(bookIds) || bookIds.length === 0) return false;
    try {
      await request('user_ebooks', {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates' },
        body: JSON.stringify(
          bookIds.map((bookId) => ({
            user_id: userId || 'guest',
            book_id: bookId
          }))
        )
      });
      return true;
    } catch (err) {
      return false;
    }
  }

  window.SupabaseService = {
    isConfigured,
    fetchBooks,
    fetchCoupons,
    syncOrder,
    syncUnlockedEbooks
  };
})();
