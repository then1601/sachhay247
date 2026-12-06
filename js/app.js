// Tầng quản lý Nghiệp vụ (Auth, Giỏ hàng, Thanh toán, Tủ sách Ebook) và Giao diện dùng chung
(function () {
  const STORAGE_KEYS = {
    USERS: 'wbs_users',
    CURRENT_USER: 'wbs_current_user',
    CART: 'wbs_cart',
    COUPON: 'wbs_coupon',
    ORDERS: 'wbs_orders',
    OWNED_EBOOKS: 'wbs_owned_ebooks',
    READING_PROGRESS: 'wbs_reading_progress',
    READER_SETTINGS: 'wbs_reader_settings',
    THEME_MODE: 'wbs_theme_mode',
    GOOGLE_BOOKS_CACHE: 'wbs_google_books_cache_v3',
    GOOGLE_CATALOG_IDS: 'wbs_google_catalog_ids_v3',
    SUPABASE_BOOKS_CACHE: 'wbs_supabase_books_cache',
    AUTH_TOKEN: 'wbs_auth_token'
  };

  let PUBLIC_RUNTIME_CONFIG = {
    BANK_CODE: 'MB',
    BANK_NAME: 'Ngân hàng nội địa (Demo)',
    BANK_ACCOUNT: '0000000000',
    BANK_OWNER: 'NHOM DU AN KHOI NGHIEP',
    SCHOOL_NAME: 'Trường Đại học [Tên Trường]',
    FACULTY_NAME: 'Khoa Quản trị Kinh doanh / CNTT',
    PROJECT_YEAR: '2026',
    TEAM_NAME: 'SáchHay247',
    TEAM_EMAIL: 'nhom.sachhay247@student.edu.vn'
  };

  function getPublicConfig() {
    return { ...PUBLIC_RUNTIME_CONFIG };
  }

  const BACKEND_FLAG_KEY = 'wbs_has_backend';
  let backendAvailableMemory = null;

  function isKnownStaticOnlyHost() {
    if (typeof window === 'undefined' || !window.location) return true;
    const { protocol, hostname, port } = window.location;
    if (protocol === 'file:') return true;
    // GitHub Pages hoặc VS Code Live Server tĩnh không có backend /api/*
    if (hostname && hostname.endsWith('.github.io')) return true;
    if (port === '5500' || port === '5501' || port === '5502') return true;
    return false;
  }

  function isBackendAvailable() {
    if (isKnownStaticOnlyHost()) return false;
    if (backendAvailableMemory !== null) return backendAvailableMemory;
    try {
      if (typeof sessionStorage !== 'undefined') {
        const cached = sessionStorage.getItem(BACKEND_FLAG_KEY);
        if (cached === '0') return false;
        if (cached === '1') return true;
      }
    } catch {}
    return true;
  }

  function setBackendAvailable(val) {
    backendAvailableMemory = Boolean(val);
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(BACKEND_FLAG_KEY, val ? '1' : '0');
      }
    } catch {}
  }

  let publicConfigPromise = null;
  function loadPublicConfig() {
    if (publicConfigPromise) return publicConfigPromise;
    if (!isBackendAvailable()) {
      publicConfigPromise = Promise.resolve(PUBLIC_RUNTIME_CONFIG);
      return publicConfigPromise;
    }
    publicConfigPromise = fetch('/api/public-config')
      .then((r) => {
        if (!r.ok) {
          if (r.status === 404 || r.status === 405) setBackendAvailable(false);
          return null;
        }
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('application/json')) {
          setBackendAvailable(false);
          return null;
        }
        setBackendAvailable(true);
        return r.json();
      })
      .then((cfg) => {
        if (!cfg) return PUBLIC_RUNTIME_CONFIG;
        PUBLIC_RUNTIME_CONFIG = { ...PUBLIC_RUNTIME_CONFIG, ...cfg };
        if (window.SUPABASE_CONFIG && cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) {
          window.SUPABASE_CONFIG.URL = cfg.SUPABASE_URL;
          window.SUPABASE_CONFIG.ANON_KEY = cfg.SUPABASE_ANON_KEY;
        }
        // Cập nhật lại footer nếu đang hiển thị để đồng bộ biến môi trường từ server
        if (typeof document !== 'undefined' && document.getElementById('site-footer')) {
          renderFooter();
        }
        return PUBLIC_RUNTIME_CONFIG;
      })
      .catch(() => {
        setBackendAvailable(false);
        return PUBLIC_RUNTIME_CONFIG;
      });
    return publicConfigPromise;
  }

  // Tải cấu hình công khai (chỉ biến công khai, không chứa secret) từ server
  loadPublicConfig();

  // Cố định số chương đọc thử miễn phí = 2 chương đầu tiên
  const FREE_PREVIEW_CHAPTERS = 2;

  function normalizeText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .trim();
  }

  function isChapterFree(chapterIndex) {
    return Number(chapterIndex) < FREE_PREVIEW_CHAPTERS;
  }

  function canReadChapter(bookId, chapterIndex) {
    return isChapterFree(chapterIndex) || hasOwnedEbook(bookId);
  }

  // Chuẩn hóa dữ liệu sách để đảm bảo luôn có giá giảm, lượt bán và cố định 2 chương đọc thử
  function ensureBookDefaults(book) {
    if (!book) return book;
    const discountPercent =
      typeof book.discountPercent === 'number'
        ? book.discountPercent
        : 20;
    const originalPhysicalPrice =
      book.originalPhysicalPrice ||
      Math.round((book.physicalPrice / (1 - discountPercent / 100)) / 1000) * 1000;
    const originalEbookPrice =
      book.originalEbookPrice ||
      Math.round((book.ebookPrice / (1 - discountPercent / 100)) / 1000) * 1000;
    const soldCount =
      typeof book.soldCount === 'number'
        ? book.soldCount
        : Math.max(12, Math.round((book.reviewsCount || 60) * 1.3));
    const chapters = Array.isArray(book.chapters)
      ? book.chapters.map((ch, idx) => ({
          ...ch,
          id: ch.id || idx + 1,
          isFree: idx < FREE_PREVIEW_CHAPTERS
        }))
      : [];

    return {
      ...book,
      discountPercent,
      originalPhysicalPrice,
      originalEbookPrice,
      soldCount,
      isFlashSale: Boolean(book.isFlashSale),
      chapters
    };
  }

  // Quản lý Dark Mode (lưu trong localStorage)
  function getThemeMode() {
    return localStorage.getItem(STORAGE_KEYS.THEME_MODE) || 'light';
  }

  function applyThemeMode(mode) {
    const cleanMode = mode === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', cleanMode);
    localStorage.setItem(STORAGE_KEYS.THEME_MODE, cleanMode);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', cleanMode === 'dark' ? '#141912' : '#FAF7F0');
    }
    const btn = document.getElementById('btn-theme-toggle');
    if (btn) {
      btn.innerHTML = cleanMode === 'dark' ? '☀️' : '🌙';
      btn.title = cleanMode === 'dark' ? 'Chuyển sang Chế độ Sáng' : 'Chuyển sang Chế độ Tối';
    }
  }

  function toggleThemeMode() {
    const next = getThemeMode() === 'dark' ? 'light' : 'dark';
    applyThemeMode(next);
  }

  applyThemeMode(getThemeMode());

  // Định dạng tiền tệ VNĐ
  function formatCurrency(amount) {
    return Number(amount || 0).toLocaleString('vi-VN') + 'đ';
  }

  // Lấy tham số trên URL
  function getQueryParam(name) {
    const params = new URLSearchParams(window.location.search);
    return params.get(name);
  }

  // Hiển thị thông báo Toast
  function showToast(message, type = 'success') {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    const icons = {
      success: '✓',
      warning: '⚠',
      error: '✕'
    };
    toast.innerHTML = `<span><strong>${icons[type] || '•'}</strong></span> <span>${message}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.25s';
      setTimeout(() => toast.remove(), 250);
    }, 3200);
  }

  // Khởi tạo dữ liệu mẫu ban đầu nếu chưa có
  function initSeedData() {
    const users = JSON.parse(localStorage.getItem(STORAGE_KEYS.USERS) || 'null');
    if (!users) {
      const demoUsers = [
        {
          id: 'user-demo',
          name: 'Sinh Viên Thử Nghiệm (Tài khoản Demo)',
          email: 'demo@student.edu.vn',
          phone: '0900000000',
          password: '123456',
          address: 'Khuôn viên trường học (Địa chỉ minh họa)',
          createdAt: '2026-01-15T08:00:00.000Z'
        }
      ];
      localStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(demoUsers));
    }

    const owned = JSON.parse(localStorage.getItem(STORAGE_KEYS.OWNED_EBOOKS) || 'null');
    if (!owned) {
      // Tài khoản demo sở hữu sẵn cuốn pg-1342 để tiện kiểm thử
      localStorage.setItem(
        STORAGE_KEYS.OWNED_EBOOKS,
        JSON.stringify({
          'user-demo': ['pg-1342']
        })
      );
    }

    const orders = JSON.parse(localStorage.getItem(STORAGE_KEYS.ORDERS) || 'null');
    if (!orders) {
      const demoOrders = [
        {
          id: 'DH882910',
          userId: 'user-demo',
          customerName: 'Sinh Viên Thử Nghiệm',
          customerEmail: 'demo@student.edu.vn',
          customerPhone: '0900000000',
          shippingAddress: 'Đơn hàng kỹ thuật số (Không giao vật lý)',
          items: [
            {
              bookId: 'pg-1342',
              title: 'Kiêu Hãnh và Định Kiến (Pride and Prejudice)',
              format: 'ebook',
              price: 35000,
              quantity: 1
            }
          ],
          subtotal: 35000,
          shippingFee: 0,
          discount: 0,
          total: 35000,
          paymentMethod: 'bank_transfer',
          paymentStatus: 'paid',
          orderStatus: 'completed',
          createdAt: '2025-02-10T10:30:00.000Z'
        }
      ];
      localStorage.setItem(STORAGE_KEYS.ORDERS, JSON.stringify(demoOrders));
    }
  }

  initSeedData();

  // ================= QUẢN LÝ SÁCH & TÍCH HỢP GOOGLE BOOKS API =================
  const COVER_GRADIENTS = [
    'linear-gradient(135deg, #1e3a8a 0%, #3b82f6 100%)',
    'linear-gradient(135deg, #0f766e 0%, #14b8a6 100%)',
    'linear-gradient(135deg, #b45309 0%, #f59e0b 100%)',
    'linear-gradient(135deg, #9d174d 0%, #ec4899 100%)',
    'linear-gradient(135deg, #4c1d95 0%, #8b5cf6 100%)',
    'linear-gradient(135deg, #065f46 0%, #10b981 100%)',
    'linear-gradient(135deg, #1e293b 0%, #3b82f6 100%)',
    'linear-gradient(135deg, #0f172a 0%, #2563eb 100%)'
  ];

  function hashString(str) {
    let hash = 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      hash = (hash << 5) - hash + s.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash);
  }

  function stripHtml(html) {
    if (!html) return '';
    return String(html)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function mapGoogleCategory(rawCategories, fallbackCategory) {
    if (fallbackCategory && fallbackCategory !== 'all') return fallbackCategory;
    const joined = (rawCategories || []).join(' ').toLowerCase();
    if (/computer|technology|programming|software|ai|web|code/.test(joined)) {
      return 'Công nghệ - Lập trình';
    }
    if (/business|economics|finance|management|marketing/.test(joined)) {
      return 'Kinh tế - Tài chính';
    }
    if (/fiction|literature|poetry|novel|drama/.test(joined)) {
      return 'Văn học - Tản văn';
    }
    if (/science|math|physics|nature|medical/.test(joined)) {
      return 'Khoa học - Công nghệ';
    }
    return 'Tâm lý - Kỹ năng';
  }

  // Chuyển đổi 1 Volume từ Google Books API sang chuẩn dữ liệu của SáchHay247
  function normalizeGoogleBook(item, defaultCategory = '') {
    const id = item.id || 'gb-' + Date.now();
    const info = item.volumeInfo || {};
    const sale = item.saleInfo || {};
    const h = hashString(id);

    const title = info.title || 'Tựa sách Google Books';
    const author =
      info.authors && info.authors.length > 0
        ? info.authors.slice(0, 2).join(', ')
        : 'Nhiều tác giả';
    const category = mapGoogleCategory(info.categories, defaultCategory);
    const publisher = info.publisher || 'NXB Tổng Hợp (Google Books)';
    const publishYear = info.publishedDate
      ? parseInt(String(info.publishedDate).slice(0, 4), 10) || 2024
      : 2024;
    const pages = info.pageCount && info.pageCount > 40 ? info.pageCount : 240 + (h % 180);
    const rating = info.averageRating
      ? Number(info.averageRating).toFixed(1)
      : (4.6 + (h % 4) * 0.1).toFixed(1);
    const reviewsCount = info.ratingsCount
      ? Number(info.ratingsCount)
      : 65 + (h % 220);
    const stock = 15 + (h % 30);

    // Xử lý Giá Sách giấy & Ebook (nếu Google Books có listPrice hợp lệ thì lấy, nếu không thì tính theo số trang)
    let physicalPrice = 110000 + Math.round(((pages % 150) * 600) / 5000) * 5000;
    let ebookPrice = Math.round((physicalPrice * 0.52) / 1000) * 1000;

    if (
      sale.listPrice &&
      sale.listPrice.amount &&
      sale.listPrice.currencyCode === 'VND' &&
      sale.listPrice.amount >= 30000
    ) {
      physicalPrice = Math.round(sale.listPrice.amount / 1000) * 1000;
      ebookPrice = Math.round((physicalPrice * 0.55) / 1000) * 1000;
    }

    // Xử lý ảnh bìa thật từ Google Books (chuyển http -> https, bỏ hiệu ứng cong mép)
    let coverImage = '';
    if (info.imageLinks) {
      const rawThumb =
        info.imageLinks.thumbnail || info.imageLinks.smallThumbnail || '';
      if (rawThumb) {
        coverImage = rawThumb
          .replace(/^http:\/\//i, 'https://')
          .replace('&edge=curl', '');
      }
    }

    const coverGradient = COVER_GRADIENTS[h % COVER_GRADIENTS.length];
    const rawDesc =
      stripHtml(info.description) ||
      stripHtml(item.searchInfo && item.searchInfo.textSnippet) ||
      `Cuốn sách "${title}" của tác giả ${author} thuộc chủ đề ${category}, mang đến góc nhìn sâu sắc, hệ thống kiến thức thực tiễn và giá trị ứng dụng cao cho độc giả.`;

    const shortDesc =
      rawDesc.length > 130 ? rawDesc.slice(0, 128).trim() + '...' : rawDesc;

    // Chia đoạn văn tạo nội dung đọc thử (Chương 1, 2 miễn phí) & các chương chuyên sâu (Chương 3, 4 khóa Ebook)
    const sentences = rawDesc
      .split(/(?<=[.!?])\s+/)
      .filter((s) => s.trim().length > 15);
    const half = Math.max(1, Math.ceil(sentences.length / 2));
    const part1 =
      sentences.slice(0, half).join(' ') ||
      `Chào mừng bạn đến với cuốn sách "${title}" của tác giả ${author}.`;
    const part2 =
      sentences.slice(half).join(' ') ||
      `Tác phẩm được xuất bản bởi ${publisher} với độ dài ${pages} trang, tập trung phân tích các khía cạnh cốt lõi trong lĩnh vực ${category}.`;

    const chapters = [
      {
        id: 1,
        title: 'Chương 1: Giới thiệu tổng quan & Đặt vấn đề',
        isFree: true,
        content: [
          part1,
          `Trong chương mở đầu của "${title}", tác giả ${author} dẫn dắt người đọc đi từ những câu hỏi nền tảng nhất của chủ đề ${category}. Thay vì đưa ra các lý thuyết khô khan, cuốn sách mở ra một bức tranh toàn cảnh dễ tiếp cận, giúp bạn định hình tư duy ngay từ những trang đầu tiên.`,
          `Thông tin xuất bản: Sách dày ${pages} trang, phát hành bởi ${publisher} (${publishYear}). Đây là một trong những đầu sách được tìm kiếm và đánh giá cao trên hệ thống Google Books.`
        ]
      },
      {
        id: 2,
        title: 'Chương 2: Những nguyên lý cốt lõi (Đọc thử miễn phí)',
        isFree: true,
        content: [
          part2,
          `Đi sâu vào chương thứ hai, "${title}" phân tích các quy luật và bài học thực tiễn giúp người đọc hiểu rõ nguyên nhân gốc rễ của vấn đề. Mỗi luận điểm đều được trình bày mạch lạc, kết hợp góc nhìn hiện đại.`,
          `Bạn đang trải nghiệm chế độ Đọc thử miễn phí (2 chương đầu) trên nền tảng SáchHay247 kết nối dữ liệu trực tiếp từ Google Books API.`
        ]
      },
      {
        id: 3,
        title: 'Chương 3: Phân tích chuyên sâu & Ứng dụng thực tiễn',
        isFree: false,
        content: [
          `Chúc mừng bạn đã sở hữu bản đầy đủ cuốn Ebook "${title}"! Ở chương 3, tác giả ${author} đi sâu vào các phương pháp thực hành cụ thể để chuyển hóa lý thuyết thành kết quả thực tế.`,
          rawDesc,
          `Việc kết hợp kỷ luật cá nhân với các khung tư duy trong chương này sẽ giúp bạn tối ưu hóa hiệu suất làm việc và ra quyết định chính xác hơn trong lĩnh vực ${category}.`
        ]
      },
      {
        id: 4,
        title: 'Chương 4: Tổng kết & Lộ trình hành động dài hạn',
        isFree: false,
        content: [
          `Chương cuối của "${title}" đúc kết lại toàn bộ những giá trị quan trọng nhất mà tác giả ${author} gửi gắm qua ${pages} trang sách.`,
          `Tri thức chỉ thực sự trở thành sức mạnh khi được áp dụng đều đặn mỗi ngày. Hãy lưu lại những ghi chú tâm đắc nhất từ cuốn sách này vào sổ tay của bạn để thực hành lâu dài.`
        ]
      }
    ];

    return {
      id,
      title,
      author,
      category,
      publisher,
      publishYear,
      pages,
      rating: Number(rating),
      reviewsCount,
      stock,
      physicalPrice,
      ebookPrice,
      coverImage,
      coverGradient,
      shortDesc,
      description: rawDesc,
      previewLink: info.previewLink || info.infoLink || '',
      isGoogleBook: true,
      chapters
    };
  }

  // Đọc/Ghi bộ nhớ đệm Google Books trong LocalStorage (dạng Map theo ID để tra cứu trên mọi trang)
  function getGoogleBooksMap() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.GOOGLE_BOOKS_CACHE) || '{}');
  }

  function saveGoogleBooksToCache(bookList) {
    const map = getGoogleBooksMap();
    bookList.forEach((b) => {
      if (b && b.id) {
        map[b.id] = b;
      }
    });
    try {
      localStorage.setItem(STORAGE_KEYS.GOOGLE_BOOKS_CACHE, JSON.stringify(map));
    } catch (err) {
      // Nếu đầy bộ nhớ LocalStorage thì giữ các cuốn mới nhất
      const trimmed = {};
      bookList.forEach((b) => {
        if (b && b.id) trimmed[b.id] = b;
      });
      localStorage.setItem(STORAGE_KEYS.GOOGLE_BOOKS_CACHE, JSON.stringify(trimmed));
    }
  }

  // Lấy danh sách sách (Ưu tiên Supabase nếu đã kết nối -> kết hợp BOOKS_DATA 20 đầu sách + Google Books nếu đã đồng bộ)
  function getBooks() {
    const supabaseCached = JSON.parse(
      localStorage.getItem(STORAGE_KEYS.SUPABASE_BOOKS_CACHE) || 'null'
    );
    const seedBooks = (window.BOOKS_DATA || []).map(ensureBookDefaults);
    const baseBooks =
      Array.isArray(supabaseCached) && supabaseCached.length > 0
        ? supabaseCached.map(ensureBookDefaults)
        : seedBooks;

    const catalogIds = JSON.parse(
      localStorage.getItem(STORAGE_KEYS.GOOGLE_CATALOG_IDS) || 'null'
    );
    const map = getGoogleBooksMap();

    if (Array.isArray(catalogIds) && catalogIds.length > 0) {
      const merged = [];
      const seen = new Set();
      // Luôn giữ toàn bộ sách gốc/Supabase lên trước
      baseBooks.forEach((b) => {
        if (b && b.id && !seen.has(b.id)) {
          seen.add(b.id);
          merged.push(b);
        }
      });
      // Bổ sung sách đã đồng bộ từ Google Books / OpenLibrary
      catalogIds.forEach((id) => {
        if (map[id] && !seen.has(id)) {
          seen.add(id);
          merged.push(ensureBookDefaults(map[id]));
        }
      });
      if (merged.length > 0) return merged;
    }

    return baseBooks;
  }

  // ================= KẾT NỐI BACKEND API (SQLite Server) =================
  function getCurrentUserId() {
    const user = getCurrentUser();
    return user ? user.id : 'guest';
  }

  function getAuthHeaders(extra = {}) {
    const headers = { 'x-user-id': getCurrentUserId(), ...extra };
    const token = localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN);
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  async function fetchBooksFromServer() {
    if (!isBackendAvailable()) return null;
    try {
      const res = await fetch('/api/books', {
        headers: getAuthHeaders()
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (Array.isArray(data.books) && data.books.length > 0) {
        const normalized = data.books.map(ensureBookDefaults);
        localStorage.setItem(STORAGE_KEYS.SUPABASE_BOOKS_CACHE, JSON.stringify(normalized));
        saveGoogleBooksToCache(normalized);
        return normalized;
      }
    } catch {
      // Fallback sang dữ liệu cục bộ nếu không chạy server.js
    }
    return null;
  }

  async function fetchBookByIdFromServer(bookId) {
    if (!isBackendAvailable()) return null;
    try {
      const res = await fetch(`/api/books/${encodeURIComponent(bookId)}`, {
        headers: getAuthHeaders()
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (data.book) {
        const normalized = ensureBookDefaults(data.book);
        saveGoogleBooksToCache([normalized]);
        return normalized;
      }
    } catch {
      return null;
    }
    return null;
  }

  // API đọc thử qua Signed URL HMAC-SHA256 (hạn 10 phút) + kiểm tra quyền ở SERVER
  async function fetchChapterFromServer(bookId, chapterIndex) {
    if (!isBackendAvailable()) return null;
    try {
      const signRes = await fetch(
        `/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterIndex)}/sign`,
        { headers: getAuthHeaders() }
      );
      const signData = await signRes.json().catch(() => ({}));
      if (signRes.status === 403) {
        return { ok: false, status: 403, locked: true, ...signData };
      }
      if (!signRes.ok || !signData.signedUrl) return null;

      const readRes = await fetch(signData.signedUrl, { headers: getAuthHeaders() });
      const readData = await readRes.json().catch(() => ({}));
      if (readRes.status === 403) {
        return { ok: false, status: 403, locked: true, ...readData };
      }
      if (!readRes.ok) return null;
      return { ok: true, status: 200, locked: false, signedUrl: signData.signedUrl, ...readData };
    } catch {
      return null;
    }
  }

  async function getReadingProgressFromServer(bookId) {
    const localState = getReadingState(bookId);
    if (!isBackendAvailable()) return localState;
    try {
      const res = await fetch(`/api/reading-progress/${encodeURIComponent(bookId)}`, {
        headers: { 'x-user-id': getCurrentUserId() }
      });
      if (res.ok) {
        const data = await res.json();
        return {
          chapterIndex: Number(data.chapterIndex) || localState.chapterIndex || 1,
          scrollPosition: Number(data.scrollPosition) || 0
        };
      }
    } catch {
      // Fallback local
    }
    return localState;
  }

  async function saveReadingProgressToServer(bookId, chapterIndex, scrollPosition = 0) {
    saveReadingProgress(bookId, chapterIndex, scrollPosition);
    if (!isBackendAvailable()) return;
    try {
      await fetch(`/api/reading-progress/${encodeURIComponent(bookId)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-user-id': getCurrentUserId()
        },
        body: JSON.stringify({
          chapterIndex: Number(chapterIndex) || 1,
          scrollPosition: Math.max(0, Math.round(Number(scrollPosition) || 0))
        })
      });
    } catch {
      // Đã lưu localStorage
    }
  }

  // Đồng bộ sách từ Backend SQLite Server (ưu tiên) hoặc Supabase
  async function syncFromSupabase() {
    const serverBooks = await fetchBooksFromServer();
    if (serverBooks && serverBooks.length > 0) {
      return { source: 'supabase', books: serverBooks };
    }
    if (!window.SupabaseService || !window.SupabaseService.isConfigured()) {
      return { source: 'local', books: getBooks() };
    }
    try {
      const [dbBooks, dbCoupons] = await Promise.all([
        window.SupabaseService.fetchBooks(),
        window.SupabaseService.fetchCoupons()
      ]);
      if (dbCoupons && Object.keys(dbCoupons).length > 0) {
        window.COUPONS = { ...(window.COUPONS || {}), ...dbCoupons };
      }
      if (Array.isArray(dbBooks) && dbBooks.length > 0) {
        const normalized = dbBooks.map(ensureBookDefaults);
        localStorage.setItem(STORAGE_KEYS.SUPABASE_BOOKS_CACHE, JSON.stringify(normalized));
        saveGoogleBooksToCache(normalized);
        return { source: 'supabase', books: getBooks() };
      }
    } catch (e) {
      // Fallback sang dữ liệu cục bộ
    }
    return { source: 'local', books: getBooks() };
  }

  // Tìm kiếm nội bộ thông minh (hỗ trợ không dấu tiếng Việt)
  function searchBooksLocal(keyword, selectedCategory = 'all') {
    const clean = normalizeText(keyword);
    const all = getBooks();
    return all.filter((book) => {
      const matchCat = selectedCategory === 'all' || book.category === selectedCategory;
      if (!matchCat) return false;
      if (!clean) return true;
      const haystack = normalizeText(
        `${book.title} ${book.author} ${book.category} ${book.shortDesc} ${book.publisher}`
      );
      return haystack.includes(clean);
    });
  }

  // Tìm sách theo publicId, id hoặc slug trên mọi trang
  function getBookById(bookId) {
    const matchBook = (b) => b && (b.publicId === bookId || b.id === bookId || b.slug === bookId);
    const supabaseCached = JSON.parse(
      localStorage.getItem(STORAGE_KEYS.SUPABASE_BOOKS_CACHE) || 'null'
    );
    if (Array.isArray(supabaseCached)) {
      const foundDb = supabaseCached.find(matchBook);
      if (foundDb) return ensureBookDefaults(foundDb);
    }
    const localSeed = (window.BOOKS_DATA || []).find(matchBook);
    if (localSeed) return ensureBookDefaults(localSeed);
    const map = getGoogleBooksMap();
    if (map[bookId]) return ensureBookDefaults(map[bookId]);
    const mapValues = Object.values(map);
    const foundMap = mapValues.find(matchBook);
    if (foundMap) return ensureBookDefaults(foundMap);
    return null;
  }

  const GOOGLE_COOLDOWN_KEY = 'wbs_google_cooldown_until';

  function isGoogleRateLimited() {
    const until = Number(localStorage.getItem(GOOGLE_COOLDOWN_KEY) || 0);
    return Date.now() < until;
  }

  function markGoogleRateLimited() {
    // Tạm ngưng gọi Google Books API 10 phút khi gặp 429 để tránh báo đỏ Console và chuyển sang OpenLibrary / Cache
    localStorage.setItem(GOOGLE_COOLDOWN_KEY, String(Date.now() + 10 * 60 * 1000));
  }

  // Chuyển đổi dữ liệu từ Open Library API (Dự phòng tự động khi Google Books giới hạn 429)
  function normalizeOpenLibraryBook(doc, defaultCategory = '') {
    const rawKey = String(doc.key || '').replace('/works/', '') || 'ol-' + Date.now();
    const id = 'ol-' + rawKey;
    const h = hashString(id);
    const title = doc.title || 'Tựa sách Quốc tế';
    const author =
      doc.author_name && doc.author_name.length > 0
        ? doc.author_name.slice(0, 2).join(', ')
        : 'Nhiều tác giả';
    const category = mapGoogleCategory(doc.subject || [], defaultCategory);
    const publishYear = doc.first_publish_year || 2023;
    const pages = doc.number_of_pages_median || 260 + (h % 160);
    const rating = doc.ratings_average
      ? Number(doc.ratings_average).toFixed(1)
      : (4.6 + (h % 4) * 0.1).toFixed(1);
    const reviewsCount = doc.ratings_count || 75 + (h % 190);
    const stock = 18 + (h % 25);

    const physicalPrice = 115000 + Math.round(((pages % 140) * 600) / 5000) * 5000;
    const ebookPrice = Math.round((physicalPrice * 0.52) / 1000) * 1000;

    let coverImage = '';
    if (doc.cover_i) {
      coverImage = `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`;
    } else if (doc.isbn && doc.isbn[0]) {
      coverImage = `https://covers.openlibrary.org/b/isbn/${doc.isbn[0]}-L.jpg`;
    }

    const coverGradient = COVER_GRADIENTS[h % COVER_GRADIENTS.length];
    const desc = `Tác phẩm "${title}" của tác giả ${author} (xuất bản lần đầu năm ${publishYear}) là một trong những cuốn sách nổi bật thuộc lĩnh vực ${category}, mang lại kiến thức nền tảng và góc nhìn sâu sắc cho người đọc.`;

    return {
      id,
      title,
      author,
      category,
      publisher: (doc.publisher && doc.publisher[0]) || 'NXB Quốc Tế',
      publishYear,
      pages,
      rating: Number(rating),
      reviewsCount,
      stock,
      physicalPrice,
      ebookPrice,
      coverImage,
      coverGradient,
      shortDesc: desc.slice(0, 128) + '...',
      description: desc,
      previewLink: `https://openlibrary.org${doc.key || ''}`,
      isGoogleBook: true,
      chapters: [
        {
          id: 1,
          title: 'Chương 1: Khởi đầu & Bối cảnh tác phẩm',
          isFree: true,
          content: [
            desc,
            `Trong chương đầu tiên của "${title}", tác giả ${author} đặt nền móng cho toàn bộ tư tưởng chính xuyên suốt ${pages} trang sách.`
          ]
        },
        {
          id: 2,
          title: 'Chương 2: Những luận điểm trọng tâm (Đọc thử miễn phí)',
          isFree: true,
          content: [
            `Chương 2 đi sâu phân tích các khía cạnh thực tiễn trong chủ đề ${category}, giúp độc giả nắm bắt nhanh cốt lõi vấn đề thông qua các ví dụ minh họa trực quan.`
          ]
        },
        {
          id: 3,
          title: 'Chương 3: Phân tích chuyên sâu & Mở rộng',
          isFree: false,
          content: [
            `Chúc mừng bạn đã mở khóa toàn văn cuốn Ebook "${title}"! Nội dung chương này đi vào ứng dụng nâng cao dành cho độc giả sở hữu sách.`
          ]
        },
        {
          id: 4,
          title: 'Chương 4: Tổng kết & Giá trị đọng lại',
          isFree: false,
          content: [
            `Chương kết khép lại hành trình khám phá cuốn sách "${title}" của tác giả ${author} với những bài học đắt giá và bền vững.`
          ]
        }
      ]
    };
  }

  // Gọi API lấy danh mục sách: Chỉ gửi 1 request duy nhất tới Google Books (tránh lỗi 429 do gọi dồn dập),
  // kết hợp kho sách tiếng Việt chọn lọc và tự động fallback sang OpenLibrary nếu IP bị Google giới hạn 429.
  async function fetchGoogleBooksCatalog(forceRefresh = false) {
    const existingIds = JSON.parse(
      localStorage.getItem(STORAGE_KEYS.GOOGLE_CATALOG_IDS) || 'null'
    );
    if (!forceRefresh && Array.isArray(existingIds) && existingIds.length >= 8) {
      return getBooks();
    }

    const seedBooks = window.BOOKS_DATA || [];
    saveGoogleBooksToCache(seedBooks);

    // Nếu Google Books chưa bị rate-limit 429, chỉ gửi 1 request gộp duy nhất
    if (!isGoogleRateLimited()) {
      try {
        const res = await fetch(
          'https://www.googleapis.com/books/v1/volumes?q=k%E1%BB%B9+n%C4%83ng+OR+l%E1%BA%ADp+tr%C3%ACnh+OR+kinh+t%E1%BA%BF&maxResults=12&printType=books'
        );

        if (res.status === 429) {
          markGoogleRateLimited();
        } else if (res.ok) {
          const data = await res.json();
          const apiBooks = (data.items || []).map((vol) => normalizeGoogleBook(vol));
          const combined = [...seedBooks, ...apiBooks];
          const unique = [];
          const seen = new Set();
          combined.forEach((b) => {
            if (b && b.id && !seen.has(b.id)) {
              seen.add(b.id);
              unique.push(b);
            }
          });
          saveGoogleBooksToCache(unique);
          localStorage.setItem(
            STORAGE_KEYS.GOOGLE_CATALOG_IDS,
            JSON.stringify(unique.map((b) => b.id))
          );
          return unique;
        }
      } catch (e) {
        // Bỏ qua lỗi mạng và chuyển sang phương án dự phòng
      }
    }

    // Nếu Google Books trả về 429 (Too Many Requests), tự động lấy thêm từ Open Library API (Không bị lỗi 429)
    try {
      const olRes = await fetch(
        'https://openlibrary.org/search.json?q=programming+OR+psychology+OR+finance&limit=8'
      );
      if (olRes.ok) {
        const olData = await olRes.json();
        const olBooks = (olData.docs || []).map((doc) => normalizeOpenLibraryBook(doc));
        const combined = [...seedBooks, ...olBooks];
        saveGoogleBooksToCache(combined);
        localStorage.setItem(
          STORAGE_KEYS.GOOGLE_CATALOG_IDS,
          JSON.stringify(combined.map((b) => b.id))
        );
        return combined;
      }
    } catch (e) {
      // Fallback hoàn toàn về BOOKS_DATA có sẵn ảnh bìa thật
    }

    localStorage.setItem(
      STORAGE_KEYS.GOOGLE_CATALOG_IDS,
      JSON.stringify(seedBooks.map((b) => b.id))
    );
    return seedBooks;
  }

  // Tìm kiếm trực tiếp theo từ khóa (Google Books 1 request -> Tự động chuyển sang OpenLibrary nếu gặp 429)
  async function searchGoogleBooksLive(keyword, selectedCategory = 'all') {
    const clean = (keyword || '').trim();
    if (!clean) return getBooks();

    const targetCat = selectedCategory !== 'all' ? selectedCategory : '';

    if (!isGoogleRateLimited()) {
      try {
        const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(
          clean
        )}&maxResults=12&printType=books`;
        const res = await fetch(url);
        if (res.status === 429) {
          markGoogleRateLimited();
        } else if (res.ok) {
          const data = await res.json();
          const books = (data.items || []).map((vol) =>
            normalizeGoogleBook(vol, targetCat)
          );
          if (books.length > 0) {
            saveGoogleBooksToCache(books);
            return books;
          }
        }
      } catch (e) {
        // Chuyển sang Open Library bên dưới
      }
    }

    // Dự phòng tìm kiếm trực tiếp qua Open Library API khi Google Books bị giới hạn 429
    try {
      const olUrl = `https://openlibrary.org/search.json?q=${encodeURIComponent(
        clean
      )}&limit=12`;
      const olRes = await fetch(olUrl);
      if (olRes.ok) {
        const olData = await olRes.json();
        const olBooks = (olData.docs || []).map((doc) =>
          normalizeOpenLibraryBook(doc, targetCat)
        );
        if (olBooks.length > 0) {
          saveGoogleBooksToCache(olBooks);
          return olBooks;
        }
      }
    } catch (e) {
      // Trả về mảng rỗng để dùng lọc cục bộ
    }

    return [];
  }

  // Lấy chi tiết 1 cuốn sách từ Google Books API nếu truy cập trực tiếp bằng URL ?id=...
  async function fetchBookByIdFromGoogle(bookId) {
    const local = getBookById(bookId);
    if (local) return local;
    if (isGoogleRateLimited()) return null;
    try {
      const res = await fetch(
        `https://www.googleapis.com/books/v1/volumes/${encodeURIComponent(bookId)}`
      );
      if (res.status === 429) {
        markGoogleRateLimited();
        return null;
      }
      if (!res.ok) return null;
      const vol = await res.json();
      const normalized = normalizeGoogleBook(vol);
      saveGoogleBooksToCache([normalized]);
      return normalized;
    } catch (e) {
      return null;
    }
  }

  // Helper tạo HTML bìa sách (Lazy-loading + width/height cố định + đường dẫn tương đối tương thích GitHub Pages subfolder)
  function renderBookCoverHTML(book) {
    if (!book) return '';
    if (book.coverImage) {
      const resolvedCover = String(book.coverImage).replace(/^\/+public\/covers\//, 'public/covers/');
      return `
        <div class="book-cover-art has-image" style="background: ${book.coverGradient};">
          <img
            src="${resolvedCover}"
            alt="${book.title.replace(/"/g, '&quot;')}"
            class="book-cover-img"
            width="200"
            height="300"
            loading="lazy"
            decoding="async"
            onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"
          />
          <div class="book-cover-fallback" style="display:none;">
            <span class="book-cover-category">${book.category}</span>
            <div class="book-cover-title">${book.title}</div>
            <span class="book-cover-author">${book.author}</span>
          </div>
        </div>
      `;
    }
    return `
      <div class="book-cover-art" style="background: ${book.coverGradient};">
        <span class="book-cover-category">${book.category}</span>
        <div class="book-cover-title">${book.title}</div>
        <span class="book-cover-author">${book.author}</span>
      </div>
    `;
  }

  // ================= QUẢN LÝ NGƯỜI DÙNG (AUTH) =================
  function getUsers() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.USERS) || '[]');
  }

  function getCurrentUser() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.CURRENT_USER) || 'null');
  }

  function registerUser({ name, email, phone, password, address }) {
    const cleanEmail = (email || '').trim().toLowerCase();
    const users = getUsers();
    if (users.some((u) => u.email.toLowerCase() === cleanEmail)) {
      return { ok: false, message: 'Email này đã được đăng ký. Vui lòng đăng nhập!' };
    }
    const newUser = {
      id: 'user-' + Date.now(),
      name: name.trim(),
      email: cleanEmail,
      phone: (phone || '').trim(),
      password,
      address: (address || '').trim(),
      createdAt: new Date().toISOString()
    };
    users.push(newUser);
    localStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(users));
    localStorage.setItem(STORAGE_KEYS.CURRENT_USER, JSON.stringify(newUser));
    return { ok: true, user: newUser };
  }

  function loginUser(email, password) {
    const cleanEmail = (email || '').trim().toLowerCase();
    const users = getUsers();
    const found = users.find(
      (u) => u.email.toLowerCase() === cleanEmail && u.password === password
    );
    if (!found) {
      return { ok: false, message: 'Email hoặc mật khẩu không chính xác!' };
    }
    localStorage.setItem(STORAGE_KEYS.CURRENT_USER, JSON.stringify(found));
    return { ok: true, user: found };
  }

  // Đăng ký qua Backend API (bcrypt + JWT), tự động fallback localStorage nếu chạy trên static host (GitHub Pages / Live Server)
  async function registerUserAsync({ name, email, phone, password, address }) {
    await loadPublicConfig();
    if (isBackendAvailable()) {
      try {
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, email, phone, password, address })
        });
        if (res.status === 404 || res.status === 405 || res.status >= 502) {
          setBackendAvailable(false);
        } else {
          const data = await res.json().catch(() => null);
          if (!data) {
            setBackendAvailable(false);
          } else {
            if (!res.ok || !data.ok) {
              return { ok: false, message: data.message || 'Đăng ký thất bại!' };
            }
            if (data.token) localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, data.token);
            if (data.user) localStorage.setItem(STORAGE_KEYS.CURRENT_USER, JSON.stringify(data.user));
            return { ok: true, user: data.user, token: data.token };
          }
        }
      } catch {
        setBackendAvailable(false);
      }
    }
    return registerUser({ name, email, phone, password, address });
  }

  // Đăng nhập qua Backend API (bcrypt + JWT + đồng bộ tủ sách), tự động fallback localStorage nếu chạy trên static host
  async function loginUserAsync(email, password) {
    await loadPublicConfig();
    if (isBackendAvailable()) {
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password })
        });
        if (res.status === 404 || res.status === 405 || res.status >= 502) {
          setBackendAvailable(false);
        } else {
          const data = await res.json().catch(() => null);
          if (!data) {
            setBackendAvailable(false);
          } else {
            if (!res.ok || !data.ok) {
              return { ok: false, message: data.message || 'Email hoặc mật khẩu không chính xác!' };
            }
            if (data.token) localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, data.token);
            if (data.user) localStorage.setItem(STORAGE_KEYS.CURRENT_USER, JSON.stringify(data.user));

            // Đồng bộ danh sách Ebook đã sở hữu từ server về local
            try {
              const libRes = await fetch('/api/library', { headers: getAuthHeaders() });
              if (libRes.ok) {
                const libData = await libRes.json();
                if (Array.isArray(libData.bookIds) && libData.bookIds.length > 0) {
                  const map = getOwnedEbooksMap();
                  const merged = new Set([...(map[data.user.id] || []), ...libData.bookIds]);
                  map[data.user.id] = Array.from(merged);
                  localStorage.setItem(STORAGE_KEYS.OWNED_EBOOKS, JSON.stringify(map));
                }
              }
            } catch {
              // Bỏ qua lỗi mạng phụ
            }

            return { ok: true, user: data.user, token: data.token };
          }
        }
      } catch {
        setBackendAvailable(false);
      }
    }
    return loginUser(email, password);
  }

  function logoutUser() {
    localStorage.removeItem(STORAGE_KEYS.CURRENT_USER);
    localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
    showToast('Đã đăng xuất tài khoản', 'success');
    setTimeout(() => {
      window.location.href = 'index.html';
    }, 400);
  }

  // ================= QUẢN LÝ TỦ SÁCH EBOOK & TIẾN ĐỘ ĐỌC =================
  function getOwnedEbooksMap() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.OWNED_EBOOKS) || '{}');
  }

  function getOwnedEbookIds() {
    const user = getCurrentUser();
    const key = user ? user.id : 'guest';
    const map = getOwnedEbooksMap();
    return map[key] || [];
  }

  function hasOwnedEbook(bookId) {
    return getOwnedEbookIds().includes(bookId);
  }

  function unlockEbooksForUser(userId, bookIds) {
    const key = userId || 'guest';
    const map = getOwnedEbooksMap();
    const current = new Set(map[key] || []);
    bookIds.forEach((id) => current.add(id));
    map[key] = Array.from(current);
    localStorage.setItem(STORAGE_KEYS.OWNED_EBOOKS, JSON.stringify(map));

    // Đồng bộ quyền sở hữu lên Backend Server (user_library)
    if (isBackendAvailable() && Array.isArray(bookIds) && bookIds.length > 0) {
      fetch('/api/library/unlock', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-id': key
        },
        body: JSON.stringify({ bookIds })
      }).catch(() => {});
    }
  }

  function getReadingState(bookId) {
    const user = getCurrentUser();
    const key = user ? user.id : 'guest';
    const all = JSON.parse(localStorage.getItem(STORAGE_KEYS.READING_PROGRESS) || '{}');
    const raw = all[key] && all[key][bookId];
    if (raw && typeof raw === 'object') {
      return {
        chapterIndex: Number(raw.chapterIndex) || 1,
        scrollPosition: Number(raw.scrollPosition) || 0
      };
    }
    return {
      chapterIndex: Number(raw) || 1,
      scrollPosition: 0
    };
  }

  function getReadingProgress(bookId) {
    return getReadingState(bookId).chapterIndex;
  }

  function saveReadingProgress(bookId, chapterId, scrollPosition = 0) {
    const user = getCurrentUser();
    const key = user ? user.id : 'guest';
    const all = JSON.parse(localStorage.getItem(STORAGE_KEYS.READING_PROGRESS) || '{}');
    if (!all[key]) all[key] = {};
    all[key][bookId] = {
      chapterIndex: Number(chapterId) || 1,
      scrollPosition: Math.max(0, Math.round(Number(scrollPosition) || 0))
    };
    localStorage.setItem(STORAGE_KEYS.READING_PROGRESS, JSON.stringify(all));
  }

  function getReaderSettings() {
    return JSON.parse(
      localStorage.getItem(STORAGE_KEYS.READER_SETTINGS) ||
        JSON.stringify({ theme: 'theme-sepia', fontSize: 18, fontFamily: 'Georgia, serif' })
    );
  }

  function saveReaderSettings(settings) {
    localStorage.setItem(STORAGE_KEYS.READER_SETTINGS, JSON.stringify(settings));
  }

  // ================= QUẢN LÝ GIỎ HÀNG LOGIC =================
  function getCart() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.CART) || '[]');
  }

  function saveCart(cart) {
    localStorage.setItem(STORAGE_KEYS.CART, JSON.stringify(cart));
    updateHeaderCartBadge();
  }

  function clearCart() {
    localStorage.removeItem(STORAGE_KEYS.CART);
    localStorage.removeItem(STORAGE_KEYS.COUPON);
    updateHeaderCartBadge();
  }

  function addToCart(bookId, format = 'physical', quantity = 1) {
    const book = getBookById(bookId);
    if (!book) return { ok: false, message: 'Không tìm thấy sách!' };

    // Logic 1: Nếu là Ebook và người dùng đã sở hữu trong Tủ sách -> Không cho mua trùng
    if (format === 'ebook' && hasOwnedEbook(bookId)) {
      showToast('Bạn đã sở hữu Ebook này! Đang mở trang đọc sách...', 'warning');
      setTimeout(() => {
        window.location.href = `reader.html?id=${bookId}`;
      }, 900);
      return { ok: false, owned: true };
    }

    const cart = getCart();
    const existingIndex = cart.findIndex(
      (item) => item.bookId === bookId && item.format === format
    );

    if (format === 'ebook') {
      // Logic 2: Ebook chỉ có số lượng = 1 cho mỗi tài khoản
      if (existingIndex > -1) {
        showToast('Ebook này đã có trong giỏ hàng (Ebook chỉ cần mua 1 bản).', 'warning');
        return { ok: false, duplicateEbook: true };
      }
      cart.push({
        bookId,
        format: 'ebook',
        quantity: 1
      });
      saveCart(cart);
      showToast(`Đã thêm Ebook "${book.title}" vào giỏ hàng!`, 'success');
      return { ok: true };
    } else {
      // Logic 3: Sách giấy kiểm tra tồn kho
      const addQty = Math.max(1, Number(quantity) || 1);
      if (existingIndex > -1) {
        const newQty = cart[existingIndex].quantity + addQty;
        if (newQty > book.stock) {
          showToast(`Số lượng vượt quá tồn kho (${book.stock} cuốn)!`, 'error');
          return { ok: false };
        }
        cart[existingIndex].quantity = newQty;
      } else {
        if (addQty > book.stock) {
          showToast(`Chỉ còn ${book.stock} cuốn trong kho!`, 'error');
          return { ok: false };
        }
        cart.push({
          bookId,
          format: 'physical',
          quantity: addQty
        });
      }
      saveCart(cart);
      showToast(`Đã thêm Sách giấy "${book.title}" vào giỏ hàng!`, 'success');
      return { ok: true };
    }
  }

  function updateCartItemQty(bookId, format, newQty) {
    const cart = getCart();
    const idx = cart.findIndex((i) => i.bookId === bookId && i.format === format);
    if (idx === -1) return;

    if (format === 'ebook') {
      // Ebook cố định số lượng 1
      cart[idx].quantity = 1;
      showToast('Bản Ebook kỹ thuật số có số lượng cố định là 1.', 'warning');
      saveCart(cart);
      return;
    }

    const book = getBookById(bookId);
    if (newQty <= 0) {
      cart.splice(idx, 1);
      saveCart(cart);
      showToast('Đã xóa sản phẩm khỏi giỏ hàng', 'success');
      return;
    }

    if (book && newQty > book.stock) {
      showToast(`Kho chỉ còn tối đa ${book.stock} cuốn!`, 'warning');
      cart[idx].quantity = book.stock;
    } else {
      cart[idx].quantity = newQty;
    }
    saveCart(cart);
  }

  function removeFromCart(bookId, format) {
    const cart = getCart().filter(
      (item) => !(item.bookId === bookId && item.format === format)
    );
    saveCart(cart);
    showToast('Đã xóa sản phẩm khỏi giỏ hàng', 'success');
  }

  function getAppliedCoupon() {
    return localStorage.getItem(STORAGE_KEYS.COUPON) || '';
  }

  function applyCouponCode(code) {
    const clean = (code || '').trim().toUpperCase();
    if (!clean) {
      localStorage.removeItem(STORAGE_KEYS.COUPON);
      return { ok: false, message: 'Vui lòng nhập mã giảm giá.' };
    }
    const coupon = window.COUPONS && window.COUPONS[clean];
    if (!coupon) {
      return { ok: false, message: 'Mã giảm giá không tồn tại hoặc đã hết hạn!' };
    }
    localStorage.setItem(STORAGE_KEYS.COUPON, clean);
    return { ok: true, coupon };
  }

  function removeCouponCode() {
    localStorage.removeItem(STORAGE_KEYS.COUPON);
  }

  // Tính toán chi tiết giỏ hàng (Tạm tính, Phí ship theo loại sách, Giảm giá, Tổng cộng)
  function getCartSummary() {
    const rawCart = getCart();
    const detailedItems = [];
    let subtotal = 0;
    let physicalSubtotal = 0;
    let hasPhysical = false;
    let hasEbook = false;
    let totalCount = 0;

    rawCart.forEach((item) => {
      const book = getBookById(item.bookId);
      if (!book) return;
      const isEbook = item.format === 'ebook';
      const unitPrice = isEbook ? book.ebookPrice : book.physicalPrice;
      const qty = isEbook ? 1 : item.quantity;
      const lineTotal = unitPrice * qty;

      subtotal += lineTotal;
      totalCount += qty;
      if (isEbook) {
        hasEbook = true;
      } else {
        hasPhysical = true;
        physicalSubtotal += lineTotal;
      }

      detailedItems.push({
        ...item,
        quantity: qty,
        book,
        title: book.title,
        author: book.author,
        coverGradient: book.coverGradient,
        unitPrice,
        lineTotal
      });
    });

    // Logic phí vận chuyển:
    // - Không có sách giấy (chỉ mua Ebook) -> Phí ship = 0đ
    // - Có sách giấy nhưng tổng tiền sách giấy >= 300.000đ -> Miễn phí ship (0đ)
    // - Có sách giấy < 300.000đ -> Phí ship 30.000đ
    let baseShippingFee = 0;
    if (hasPhysical) {
      baseShippingFee = physicalSubtotal >= 300000 ? 0 : 30000;
    }

    // Xử lý mã giảm giá
    const couponCode = getAppliedCoupon();
    const couponObj = couponCode && window.COUPONS ? window.COUPONS[couponCode] : null;
    let discountAmount = 0;
    let shippingDiscount = 0;
    let couponMessage = '';

    if (couponObj && detailedItems.length > 0) {
      if (couponObj.type === 'percent') {
        discountAmount = Math.round((subtotal * couponObj.value) / 100);
        couponMessage = `Đã áp dụng mã ${couponObj.code} (-${couponObj.value}%)`;
      } else if (couponObj.type === 'fixed') {
        if (subtotal >= (couponObj.minSubtotal || 0)) {
          discountAmount = couponObj.value;
          couponMessage = `Đã áp dụng mã ${couponObj.code} (-${formatCurrency(couponObj.value)})`;
        } else {
          couponMessage = `Mã ${couponObj.code} yêu cầu đơn tối thiểu ${formatCurrency(couponObj.minSubtotal)}`;
        }
      } else if (couponObj.type === 'freeship') {
        if (baseShippingFee > 0) {
          shippingDiscount = baseShippingFee;
          couponMessage = `Đã áp dụng mã ${couponObj.code} (Miễn phí vận chuyển)`;
        } else {
          couponMessage = `Đơn hàng của bạn đã được miễn phí vận chuyển sẵn`;
        }
      }
    }

    const finalShippingFee = Math.max(0, baseShippingFee - shippingDiscount);
    const total = Math.max(0, subtotal - discountAmount + finalShippingFee);

    return {
      items: detailedItems,
      totalCount,
      subtotal,
      physicalSubtotal,
      hasPhysical,
      hasEbook,
      onlyEbook: hasEbook && !hasPhysical,
      baseShippingFee,
      shippingDiscount,
      shippingFee: finalShippingFee,
      discountAmount,
      couponCode: couponObj ? couponObj.code : '',
      couponMessage,
      total
    };
  }

  // ================= QUẢN LÝ ĐƠN HÀNG & THANH TOÁN =================
  function getOrders() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.ORDERS) || '[]');
  }

  function getUserOrders() {
    const user = getCurrentUser();
    const orders = getOrders();
    if (!user) {
      return orders.filter((o) => o.userId === 'guest');
    }
    return orders.filter((o) => o.userId === user.id);
  }

  function createOrder({
    customerName,
    customerEmail,
    customerPhone,
    shippingAddress,
    note,
    paymentMethod
  }) {
    const summary = getCartSummary();
    if (summary.items.length === 0) {
      return { ok: false, message: 'Giỏ hàng đang trống!' };
    }

    // Kiểm tra logic COD: Đơn chỉ có Ebook không thể chọn COD
    if (summary.onlyEbook && paymentMethod === 'cod') {
      return {
        ok: false,
        message: 'Đơn hàng chỉ có Ebook kỹ thuật số không áp dụng giao hàng thu tiền (COD). Vui lòng chọn Chuyển khoản ngân hàng!'
      };
    }

    const user = getCurrentUser();
    const orderId = 'DH' + Math.floor(100000 + Math.random() * 900000);

    // Nếu chọn Chuyển khoản ngân hàng: trạng thái ban đầu là chờ xác nhận chuyển khoản (pending_transfer)
    // Nếu chọn COD: trạng thái là cod_pending (Thanh toán khi nhận hàng)
    const isCOD = paymentMethod === 'cod';

    const newOrder = {
      id: orderId,
      userId: user ? user.id : 'guest',
      customerName: customerName.trim(),
      customerEmail: customerEmail.trim(),
      customerPhone: customerPhone.trim(),
      shippingAddress: summary.hasPhysical
        ? shippingAddress.trim()
        : 'Kích hoạt trực tuyến trong Tủ sách (Ebook)',
      note: (note || '').trim(),
      items: summary.items.map((i) => ({
        bookId: i.bookId,
        title: i.title,
        format: i.format,
        price: i.unitPrice,
        quantity: i.quantity
      })),
      hasPhysical: summary.hasPhysical,
      hasEbook: summary.hasEbook,
      subtotal: summary.subtotal,
      shippingFee: summary.shippingFee,
      discount: summary.discountAmount,
      total: summary.total,
      paymentMethod, // 'bank_transfer' | 'cod'
      paymentStatus: isCOD ? 'cod_unpaid' : 'awaiting_transfer',
      orderStatus: isCOD ? 'shipping' : 'awaiting_payment',
      createdAt: new Date().toISOString()
    };

    const orders = getOrders();
    orders.unshift(newOrder);
    localStorage.setItem(STORAGE_KEYS.ORDERS, JSON.stringify(orders));

    // Đồng bộ đơn hàng lên Supabase (nếu đã cấu hình)
    if (window.SupabaseService && window.SupabaseService.isConfigured()) {
      window.SupabaseService.syncOrder(newOrder);
    }

    // Xóa giỏ hàng sau khi tạo đơn
    clearCart();

    return { ok: true, order: newOrder };
  }

  // Xác nhận hoàn tất thanh toán (Dùng cho xác nhận Chuyển khoản QR hoặc Giả lập đã thu tiền COD)
  function confirmOrderPaid(orderId) {
    const orders = getOrders();
    const idx = orders.findIndex((o) => o.id === orderId);
    if (idx === -1) return { ok: false, message: 'Không tìm thấy đơn hàng!' };

    const order = orders[idx];
    order.paymentStatus = 'paid';
    order.orderStatus = order.hasPhysical ? 'shipping_paid' : 'completed';
    if (order.paymentMethod === 'cod') {
      order.orderStatus = 'completed';
    }
    order.paidAt = new Date().toISOString();

    localStorage.setItem(STORAGE_KEYS.ORDERS, JSON.stringify(orders));

    // Mở khóa toàn bộ Ebook có trong đơn hàng cho tài khoản
    const ebookIds = order.items
      .filter((i) => i.format === 'ebook')
      .map((i) => i.bookId);

    if (ebookIds.length > 0) {
      unlockEbooksForUser(order.userId, ebookIds);
    }

    // Đồng bộ trạng thái đã thanh toán & Ebook mở khóa lên Supabase
    if (window.SupabaseService && window.SupabaseService.isConfigured()) {
      window.SupabaseService.syncOrder(order);
      if (ebookIds.length > 0) {
        window.SupabaseService.syncUnlockedEbooks(order.userId, ebookIds);
      }
    }

    return { ok: true, order, unlockedCount: ebookIds.length };
  }

  // ================= GIAO DIỆN HEADER (DESKTOP) & FLOATING BOTTOM TAB BAR (MOBILE) =================
  function updateHeaderCartBadge() {
    const summary = getCartSummary();
    const count = summary.totalCount;
    const desktopBadge = document.getElementById('header-cart-badge');
    if (desktopBadge) {
      desktopBadge.textContent = count > 0 ? count : '';
      desktopBadge.setAttribute('data-count', String(count));
    }
    const tabBadge = document.getElementById('tab-cart-badge');
    if (tabBadge) {
      tabBadge.textContent = count > 0 ? count : '';
      tabBadge.setAttribute('data-count', String(count));
    }
  }

  function renderHeader(activePage = '', options = {}) {
    const headerEl = document.getElementById('site-header');
    const user = getCurrentUser();
    const summary = getCartSummary();
    const ownedCount = getOwnedEbookIds().length;
    const isDark = getThemeMode() === 'dark';
    const hideTabBar = Boolean(options.hideTabBar);

    if (headerEl) {
      headerEl.className = 'site-header' + (window.scrollY > 10 ? ' scrolled' : '');
      headerEl.innerHTML = `
        <div class="container navbar">
          <a href="index.html" class="brand" aria-label="SáchHay247 - Trang chủ">
            <span class="brand-icon">🌿</span>
            <span>SáchHay<span style="color:var(--primary)">247</span></span>
          </a>

          <!-- Navbar ngang trên Desktop (>= 1024px) -->
          <nav class="desktop-nav" aria-label="Điều hướng chính">
            <a href="index.html" class="desktop-nav-link ${activePage === 'home' ? 'active' : ''}">
              🌿 Khám phá
            </a>
            <a href="library.html" class="desktop-nav-link ${activePage === 'library' ? 'active' : ''}">
              📖 Tủ sách ${ownedCount > 0 ? `<span class="badge badge-ebook">${ownedCount}</span>` : ''}
            </a>
            <a href="cart.html" class="desktop-nav-link ${activePage === 'cart' ? 'active' : ''}">
              🛒 Giỏ hàng
              <span class="badge badge-danger" id="header-cart-badge" data-count="${summary.totalCount}" style="${summary.totalCount > 0 ? '' : 'display:none;'}">${summary.totalCount > 0 ? summary.totalCount : ''}</span>
            </a>
            <a href="${user ? 'library.html' : 'auth.html'}" class="desktop-nav-link ${activePage === 'auth' ? 'active' : ''}">
              👤 ${user ? user.name.split(' ').slice(-2).join(' ') : 'Tài khoản'}
            </a>
          </nav>

          <div class="header-right-mini">
            <button
              type="button"
              id="btn-theme-toggle"
              class="icon-circle-btn"
              aria-label="Chuyển đổi giao diện Sáng / Tối"
              title="${isDark ? 'Chuyển sang Chế độ Sáng' : 'Chuyển sang Chế độ Tối'}"
            >
              ${isDark ? '☀️' : '🌙'}
            </button>
            ${
              user
                ? `<button type="button" class="btn btn-outline-subtle btn-sm desktop-only-action" id="btn-logout">Đăng xuất</button>`
                : ''
            }
          </div>
        </div>
      `;
    }

    // Xóa bottom tab bar cũ nếu có để render lại sạch sẽ
    const existingTabBar = document.getElementById('mobile-bottom-tab-bar');
    if (existingTabBar) existingTabBar.remove();

    if (!hideTabBar) {
      document.body.classList.remove('no-tab-bar');
      const tabNav = document.createElement('nav');
      tabNav.id = 'mobile-bottom-tab-bar';
      tabNav.className = 'bottom-tab-bar';
      tabNav.setAttribute('aria-label', 'Thanh điều hướng dưới đáy');
      tabNav.innerHTML = `
        <a href="index.html" class="tab-item ${activePage === 'home' ? 'active' : ''}">
          <span class="tab-icon-wrap">🌿</span>
          <span>Khám phá</span>
        </a>
        <a href="library.html" class="tab-item ${activePage === 'library' ? 'active' : ''}">
          <span class="tab-icon-wrap">📖</span>
          <span>Tủ sách</span>
        </a>
        <a href="cart.html" class="tab-item ${activePage === 'cart' ? 'active' : ''}">
          <span class="tab-icon-wrap">
            🛒
            <span class="tab-badge" id="tab-cart-badge" data-count="${summary.totalCount}">${summary.totalCount > 0 ? summary.totalCount : ''}</span>
          </span>
          <span>Giỏ hàng</span>
        </a>
        <a href="auth.html" class="tab-item ${activePage === 'auth' ? 'active' : ''}">
          <span class="tab-icon-wrap">👤</span>
          <span>${user ? 'Hồ sơ' : 'Tài khoản'}</span>
        </a>
      `;
      document.body.appendChild(tabNav);
    } else {
      document.body.classList.add('no-tab-bar');
    }

    const themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
      themeBtn.addEventListener('click', toggleThemeMode);
    }

    const logoutBtn = document.getElementById('btn-logout');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', logoutUser);
    }

    if (!window._wbsScrollAttached) {
      window._wbsScrollAttached = true;
      window.addEventListener(
        'scroll',
        () => {
          const hdr = document.getElementById('site-header');
          if (!hdr) return;
          if (window.scrollY > 10) {
            hdr.classList.add('scrolled');
          } else {
            hdr.classList.remove('scrolled');
          }
        },
        { passive: true }
      );
    }
  }

  function syncFooterAccordions() {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const isDesktop = window.matchMedia('(min-width: 768px)').matches;
    document.querySelectorAll('.footer-accordion').forEach((det) => {
      if (isDesktop) {
        det.setAttribute('open', '');
      } else {
        det.removeAttribute('open');
      }
    });
  }

  function renderFooter() {
    const footerEl = document.getElementById('site-footer');
    if (!footerEl) return;

    const cfg = getPublicConfig();
    const isDesktop =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(min-width: 768px)').matches;
    const openAttr = isDesktop ? 'open' : '';

    footerEl.className = 'site-footer';
    footerEl.innerHTML = `
      <div class="container">
        <div class="footer-academic-layout">
          <!-- Cột giới thiệu dự án học phần -->
          <div class="footer-brand-col">
            <a href="index.html" class="footer-brand-logo">
              <span class="brand-icon">🌿</span>
              <span class="footer-logo-text">SáchHay<span class="footer-logo-accent">247</span></span>
            </a>

            <p class="footer-academic-desc">
              Dự án học phần Khởi nghiệp - <strong>${cfg.SCHOOL_NAME}</strong> - <strong>${cfg.PROJECT_YEAR}</strong>.
              Website demo phục vụ học tập, không phải sàn thương mại điện tử thương mại.
            </p>

            <!-- Phương thức thanh toán hỗ trợ (chỉ chip chữ + icon trung tính, không logo thương hiệu) -->
            <div class="footer-payment-section">
              <span class="footer-payment-label">Phương thức thanh toán hỗ trợ (mô phỏng):</span>
              <div class="footer-payment-chips" aria-label="Phương thức thanh toán hỗ trợ">
                <span class="payment-neutral-chip">📦 COD (Khi nhận hàng)</span>
                <span class="payment-neutral-chip">🏦 Chuyển khoản QR</span>
              </div>
            </div>
          </div>

          <!-- 3 cột thông tin (Accordion thu gọn trên di động, mở 3 cột từ >= 768px) -->
          <div class="footer-accordions-grid">
            <details class="footer-accordion" ${openAttr}>
              <summary class="footer-accordion-summary">
                <span>Dịch vụ</span>
                <span class="accordion-chevron" aria-hidden="true">▾</span>
              </summary>
              <ul class="footer-link-list">
                <li><a href="info.html?topic=about">Giới thiệu</a></li>
                <li><a href="info.html?topic=terms">Điều khoản sử dụng</a></li>
                <li><a href="info.html?topic=privacy">Chính sách bảo mật</a></li>
              </ul>
            </details>

            <details class="footer-accordion" ${openAttr}>
              <summary class="footer-accordion-summary">
                <span>Hỗ trợ (Minh họa)</span>
                <span class="accordion-chevron" aria-hidden="true">▾</span>
              </summary>
              <ul class="footer-link-list">
                <li><a href="info.html?topic=return">Chính sách đổi trả</a></li>
                <li><a href="info.html?topic=shipping">Vận chuyển</a></li>
                <li><a href="info.html?topic=payment">Hướng dẫn thanh toán</a></li>
              </ul>
            </details>

            <details class="footer-accordion" ${openAttr}>
              <summary class="footer-accordion-summary">
                <span>Liên hệ nhóm</span>
                <span class="accordion-chevron" aria-hidden="true">▾</span>
              </summary>
              <ul class="footer-link-list footer-contact-list">
                <li>👥 Nhóm: <strong>${cfg.TEAM_NAME}</strong></li>
                <li>✉️ Email: <a href="mailto:${cfg.TEAM_EMAIL}" style="color:var(--primary);font-weight:600;">${cfg.TEAM_EMAIL}</a></li>
                <li>🎓 ${cfg.SCHOOL_NAME} — ${cfg.FACULTY_NAME}</li>
              </ul>
            </details>
          </div>
        </div>

        <div class="footer-bottom">
          Nội dung đọc thử thuộc phạm vi công cộng hoặc là nội dung minh họa. Thông tin sách và ảnh bìa lấy từ Google Books / Open Library / Project Gutenberg / Wikisource. © ${cfg.PROJECT_YEAR} Nhóm ${cfg.TEAM_NAME} - Sản phẩm phục vụ học tập.
        </div>
      </div>
    `;

    if (typeof window !== 'undefined' && window.matchMedia && !window._wbsFooterMediaAttached) {
      window._wbsFooterMediaAttached = true;
      const mq = window.matchMedia('(min-width: 768px)');
      if (mq.addEventListener) {
        mq.addEventListener('change', syncFooterAccordions);
      }
    }
  }

  // Modal hiển thị QR Chuyển khoản Ngân hàng dùng chung cho cả Checkout & Lịch sử đơn hàng
  function openBankTransferModal(order, onConfirmCallback) {
    const existing = document.getElementById('bank-qr-modal');
    if (existing) existing.remove();

    const transferContent = `SACHHAY ${order.id}`;
    const bankCode = PUBLIC_RUNTIME_CONFIG.BANK_CODE || 'MB';
    const bankName = PUBLIC_RUNTIME_CONFIG.BANK_NAME || 'Ngân hàng nội địa (Demo)';
    const bankAccount = PUBLIC_RUNTIME_CONFIG.BANK_ACCOUNT || '0000000000';
    const bankOwner = PUBLIC_RUNTIME_CONFIG.BANK_OWNER || 'NHOM DU AN KHOI NGHIEP';
    // Sử dụng ảnh QR minh họa theo cấu hình biến môi trường công khai
    const qrUrl = `https://img.vietqr.io/image/${encodeURIComponent(bankCode)}-${encodeURIComponent(bankAccount)}-compact2.png?amount=${order.total}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(bankOwner)}`;

    const backdrop = document.createElement('div');
    backdrop.id = 'bank-qr-modal';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h3 style="font-size:1.25rem;color:var(--primary);">🏦 Thanh toán Chuyển khoản QR (Demo)</h3>
          <button type="button" id="close-qr-modal" style="background:none;border:none;font-size:1.4rem;cursor:pointer;color:var(--text-muted);">&times;</button>
        </div>
        <p style="font-size:0.9rem;color:var(--text-muted);text-align:center;">
          Mô phỏng quét mã QR chuyển khoản cho đơn hàng <strong>#${order.id}</strong>
        </p>

        <div class="qr-frame">
          <img src="${qrUrl}" alt="Mã QR Chuyển khoản minh họa" style="max-height:100%;object-fit:contain;"
               onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
          <div style="display:none;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:10px;font-size:0.8rem;color:var(--primary);">
            <div style="font-size:2.4rem;margin-bottom:6px;">📲</div>
            <strong>MÃ QR CHUYỂN KHOẢN (DEMO)</strong>
            <span>${formatCurrency(order.total)}</span>
          </div>
        </div>

        <div class="bank-info-table">
          <div class="bank-info-row">
            <span style="color:var(--text-muted);">Ngân hàng:</span>
            <strong>${bankName}</strong>
          </div>
          <div class="bank-info-row">
            <span style="color:var(--text-muted);">Số tài khoản:</span>
            <strong>${bankAccount}</strong>
          </div>
          <div class="bank-info-row">
            <span style="color:var(--text-muted);">Chủ tài khoản:</span>
            <strong>${bankOwner}</strong>
          </div>
          <div class="bank-info-row">
            <span style="color:var(--text-muted);">Số tiền cần chuyển:</span>
            <strong style="color:var(--danger);font-size:1.05rem;">${formatCurrency(order.total)}</strong>
          </div>
          <div class="bank-info-row">
            <span style="color:var(--text-muted);">Nội dung CK:</span>
            <strong style="color:var(--primary);background:var(--primary-light);padding:2px 8px;border-radius:4px;">${transferContent}</strong>
          </div>
        </div>

        ${
          order.hasEbook
            ? `<div style="background:#faf5ff;border:1px solid #ddd6fe;color:#5b21b6;padding:10px 14px;border-radius:8px;font-size:0.85rem;margin-bottom:16px;">
                ⚡ <strong>Kích hoạt tự động:</strong> Ngay khi xác nhận chuyển khoản, các cuốn <strong>Ebook</strong> trong đơn sẽ được mở khóa toàn bộ chương trong Tủ sách của bạn.
              </div>`
            : ''
        }

        <div style="display:flex;gap:10px;margin-top:16px;">
          <button type="button" class="btn btn-outline" id="btn-later-qr" style="flex:1;">Để sau</button>
          <button type="button" class="btn btn-success" id="btn-confirm-qr" style="flex:1.6;">
            ✓ Tôi đã chuyển khoản
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const closeModal = () => {
      backdrop.remove();
      if (typeof onConfirmCallback === 'function') {
        onConfirmCallback(false);
      }
    };

    document.getElementById('close-qr-modal').addEventListener('click', closeModal);
    document.getElementById('btn-later-qr').addEventListener('click', closeModal);
    document.getElementById('btn-confirm-qr').addEventListener('click', () => {
      const res = confirmOrderPaid(order.id);
      backdrop.remove();
      if (res.ok) {
        showToast(
          res.unlockedCount > 0
            ? `Thanh toán thành công! Đã mở khóa ${res.unlockedCount} Ebook trong Tủ sách.`
            : 'Xác nhận thanh toán chuyển khoản thành công!',
          'success'
        );
      }
      if (typeof onConfirmCallback === 'function') {
        onConfirmCallback(true, res.order);
      }
    });
  }

  // Tải sách miễn phí thực tế trực tiếp từ Project Gutenberg qua Gutendex API (miễn phí, không cần API key)
  function normalizeGutendexBook(item) {
    const id = `pg-${item.id}`;
    const h = hashString(id);
    const title = item.title || 'Tác phẩm Project Gutenberg';
    const author =
      item.authors && item.authors.length > 0
        ? item.authors
            .slice(0, 2)
            .map((a) => a.name.split(', ').reverse().join(' '))
            .join(', ')
        : 'Tác giả kinh điển';
    const subjects = (item.subjects || []).join(' ').toLowerCase();
    let category = 'Văn học Kinh điển';
    if (/detective|adventure|mystery|horror|sea/.test(subjects)) {
      category = 'Trinh thám - Phiêu lưu';
    } else if (/fairy|children|juvenile/.test(subjects)) {
      category = 'Thiếu nhi - Cổ tích';
    } else if (/philosophy|war|politics|ethics/.test(subjects)) {
      category = 'Triết học - Chiến lược';
    }

    const coverImage = (item.formats && item.formats['image/jpeg']) || '';
    const downloads = Number(item.download_count || 500);
    const physicalPrice = 95000 + (h % 8) * 10000;
    const ebookPrice = 29000 + (h % 4) * 5000;
    const discountPercent = 25;

    return ensureBookDefaults({
      id,
      title,
      author,
      category,
      publisher: 'Project Gutenberg (Miễn phí)',
      publishYear: (item.authors && item.authors[0] && item.authors[0].death_year) || 1900,
      pages: 260 + (h % 220),
      rating: Number((4.7 + (h % 3) * 0.1).toFixed(1)),
      reviewsCount: Math.min(999, Math.max(80, Math.round(downloads / 50))),
      stock: 25,
      originalPhysicalPrice: Math.round((physicalPrice / 0.75) / 1000) * 1000,
      physicalPrice,
      originalEbookPrice: Math.round((ebookPrice / 0.75) / 1000) * 1000,
      ebookPrice,
      discountPercent,
      soldCount: Math.min(850, Math.max(45, Math.round(downloads / 80))),
      isFlashSale: false,
      coverImage,
      coverGradient: COVER_GRADIENTS[h % COVER_GRADIENTS.length],
      sourceUrl: `https://www.gutenberg.org/ebooks/${item.id}`,
      shortDesc: `Tác phẩm miễn phí bản quyền thuộc Project Gutenberg (#${item.id}) của tác giả ${author}.`,
      description: `Tác phẩm "${title}" của tác giả ${author} thuộc kho sách miễn phí Project Gutenberg (#${item.id}) với hơn ${downloads.toLocaleString('vi-VN')} lượt tải đọc toàn cầu.`,
      chapters: [
        {
          id: 1,
          title: 'Chương 1: Mở đầu tác phẩm',
          isFree: true,
          content: [
            `Bạn đang đọc thử tác phẩm "${title}" của tác giả ${author} — bản miễn phí công khai thuộc kho Project Gutenberg (#${item.id}).`,
            `Tác phẩm thuộc thể loại ${category} và nằm trong danh sách sách kinh điển có lượt tải cao nhất trên Project Gutenberg (${downloads.toLocaleString('vi-VN')} lượt tải).`
          ]
        },
        {
          id: 2,
          title: 'Chương 2: Giới thiệu nội dung & Bối cảnh',
          isFree: true,
          content: [
            `Chương 2 mở miễn phí theo chế độ cố định đọc thử 2 chương đầu của SáchHay247. Bạn có thể xem toàn văn gốc miễn phí trên Project Gutenberg hoặc sở hữu bản Ebook Việt hóa trên hệ thống.`
          ]
        },
        {
          id: 3,
          title: 'Chương 3: Diễn biến chính (Bản đầy đủ)',
          isFree: false,
          content: [
            `Chúc mừng bạn đã mở khóa bản đầy đủ tác phẩm "${title}" trong Tủ sách SáchHay247.`
          ]
        },
        {
          id: 4,
          title: 'Chương 4: Hồi kết & Dư âm tác phẩm',
          isFree: false,
          content: [
            `Khép lại tác phẩm kinh điển "${title}" của tác giả ${author}.`
          ]
        }
      ]
    });
  }

  async function fetchGutendexBooks(query = '') {
    try {
      const url = query
        ? `https://gutendex.com/books/?search=${encodeURIComponent(query)}`
        : 'https://gutendex.com/books/?sort=popular';
      const res = await fetch(url);
      if (!res.ok) return [];
      const data = await res.json();
      const mapped = (data.results || [])
        .slice(0, 12)
        .map(normalizeGutendexBook);
      if (mapped.length > 0) {
        saveGoogleBooksToCache(mapped);
        const existingIds = JSON.parse(
          localStorage.getItem(STORAGE_KEYS.GOOGLE_CATALOG_IDS) || '[]'
        );
        const mergedIds = Array.from(new Set([...existingIds, ...mapped.map((b) => b.id)]));
        localStorage.setItem(STORAGE_KEYS.GOOGLE_CATALOG_IDS, JSON.stringify(mergedIds));
      }
      return mapped;
    } catch (e) {
      return [];
    }
  }

  // Xuất API ra biến toàn cục window.App
  window.App = {
    FREE_PREVIEW_CHAPTERS,
    getPublicConfig,
    loadPublicConfig,
    normalizeText,
    isChapterFree,
    canReadChapter,
    formatCurrency,
    getQueryParam,
    showToast,
    getBooks,
    getBookById,
    fetchBooksFromServer,
    fetchBookByIdFromServer,
    fetchChapterFromServer,
    getReadingProgressFromServer,
    saveReadingProgressToServer,
    getReadingState,
    syncFromSupabase,
    searchBooksLocal,
    fetchGutendexBooks,
    fetchGoogleBooksCatalog,
    searchGoogleBooksLive,
    fetchBookByIdFromGoogle,
    renderBookCoverHTML,
    getCurrentUser,
    registerUser,
    registerUserAsync,
    loginUser,
    loginUserAsync,
    logoutUser,
    hasOwnedEbook,
    getOwnedEbookIds,
    getReadingProgress,
    saveReadingProgress,
    getReaderSettings,
    saveReaderSettings,
    getCart,
    addToCart,
    updateCartItemQty,
    removeFromCart,
    clearCart,
    applyCouponCode,
    removeCouponCode,
    getCartSummary,
    createOrder,
    getUserOrders,
    confirmOrderPaid,
    renderHeader,
    renderFooter,
    openBankTransferModal
  };
})();
