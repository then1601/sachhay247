const path = require('node:path');
const dotenv = require('dotenv');

const ROOT_DIR = __dirname;
dotenv.config({ path: path.join(ROOT_DIR, '.env') });

const REQUIRED_ENV = ['JWT_SECRET', 'SIGNING_SECRET'];
const missing = REQUIRED_ENV.filter(
  (key) => !process.env[key] || String(process.env[key]).trim().length < 16
);

if (missing.length > 0) {
  const msg =
    `\n[CONFIG ERROR] Thiếu hoặc quá ngắn (<16 ký tự) biến môi trường bắt buộc: ${missing.join(', ')}.\n` +
    `Vui lòng sao chép file ".env.example" thành ".env" và điền các secret ngẫu nhiên trước khi khởi động.\n`;
  throw new Error(msg);
}

const PORT = Number(process.env.PORT || 3000);
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const CORS_ORIGINS = (process.env.CORS_ORIGINS || BASE_URL)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const DB_PATH = path.resolve(ROOT_DIR, process.env.DB_PATH || 'data/sachhay247.db');
const COVERS_DIR = path.resolve(ROOT_DIR, process.env.COVERS_DIR || 'public/covers');
const COVERS_PUBLIC_PATH = '/' + String(process.env.COVERS_PUBLIC_PATH || 'public/covers').replace(/^\/+|\/+$/g, '');

const config = {
  ROOT_DIR,
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT,
  BASE_URL,
  CORS_ORIGINS,

  // Đường dẫn lưu trữ tương đối từ gốc dự án
  DB_PATH,
  COVERS_DIR,
  COVERS_PUBLIC_PATH,

  // Secrets chỉ dùng ở SERVER (tuyệt đối không gửi xuống client)
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '7d',
  SIGNING_SECRET: process.env.SIGNING_SECRET,
  SIGNED_URL_TTL_SECONDS: Number(process.env.SIGNED_URL_TTL_SECONDS || 600), // 10 phút

  // Rate limit
  RATE_LIMIT_LOGIN_MAX: Number(process.env.RATE_LIMIT_LOGIN_MAX || 20),
  RATE_LIMIT_SEARCH_MAX: Number(process.env.RATE_LIMIT_SEARCH_MAX || 120),
  RATE_LIMIT_CHAPTER_MAX: Number(process.env.RATE_LIMIT_CHAPTER_MAX || 60),

  // Biến công khai (chỉ các biến tiền tố PUBLIC_/VITE_ không chứa secret mới gửi xuống client)
  PUBLIC_CONFIG: {
    BASE_URL: process.env.VITE_BASE_URL || '',
    COVERS_PUBLIC_PATH,
    SUPABASE_URL: process.env.VITE_SUPABASE_URL || '',
    SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY || '',
    BANK_CODE: process.env.VITE_BANK_CODE || 'MB',
    BANK_NAME: process.env.VITE_BANK_NAME || 'Ngân hàng nội địa (Demo)',
    BANK_ACCOUNT: process.env.VITE_BANK_ACCOUNT || '0000000000',
    BANK_OWNER: process.env.VITE_BANK_OWNER || 'NHOM DU AN KHOI NGHIEP',
    SCHOOL_NAME: process.env.VITE_SCHOOL_NAME || 'Trường Đại học [Tên Trường]',
    FACULTY_NAME: process.env.VITE_FACULTY_NAME || 'Khoa Quản trị Kinh doanh / CNTT',
    PROJECT_YEAR: process.env.VITE_PROJECT_YEAR || '2026',
    TEAM_NAME: process.env.VITE_TEAM_NAME || 'SáchHay247',
    TEAM_EMAIL: process.env.VITE_TEAM_EMAIL || 'nhom.sachhay247@student.edu.vn'
  }
};

module.exports = config;
