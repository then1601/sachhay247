const crypto = require('node:crypto');
const config = require('../config');

function computeHmacHex(pathname, uid, exp) {
  return crypto
    .createHmac('sha256', config.SIGNING_SECRET)
    .update(`${pathname}|${uid}|${exp}`)
    .digest('hex');
}

/**
 * Tạo URL đọc chương có chữ ký HMAC-SHA256 + thời hạn (mặc định 10 phút = 600 giây)
 */
function signUrl(pathname, { userId = 'guest', expiresInSec = config.SIGNED_URL_TTL_SECONDS } = {}) {
  const cleanPath = String(pathname || '').split('?')[0];
  const uid = String(userId || 'guest');
  const exp = Math.floor(Date.now() / 1000) + Math.max(1, Number(expiresInSec) || 600);
  const sig = computeHmacHex(cleanPath, uid, exp);
  const qs = new URLSearchParams({ uid, exp: String(exp), sig }).toString();
  return {
    url: `${cleanPath}?${qs}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    exp,
    sig
  };
}

/**
 * Xác thực chữ ký HMAC-SHA256 + hạn dùng bằng crypto.timingSafeEqual
 */
function verifyUrl(pathname, query = {}) {
  const cleanPath = String(pathname || '').split('?')[0];
  const uid = query.uid ? String(query.uid) : '';
  const exp = Number(query.exp);
  const sig = query.sig ? String(query.sig) : '';

  if (!uid || !Number.isFinite(exp) || !sig) {
    return { valid: false, reason: 'MISSING_PARAMS' };
  }

  const now = Math.floor(Date.now() / 1000);
  if (now > exp) {
    return { valid: false, reason: 'EXPIRED' };
  }

  const expected = computeHmacHex(cleanPath, uid, exp);
  if (sig.length !== expected.length) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  try {
    const a = Buffer.from(sig, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'INVALID_SIGNATURE' };
    }
  } catch {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  return { valid: true, uid, exp };
}

module.exports = {
  signUrl,
  verifyUrl
};
