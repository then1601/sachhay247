#!/usr/bin/env node
/**
 * SáchHay247 - Script nạp dữ liệu sách tự động (npm run seed)
 * - Nguồn metadata & bìa: Google Books API (langRestrict=vi) + Open Library fallback + Gutenberg cover
 * - Nguồn toàn văn: vi.wikisource.org (MediaWiki API) & Project Gutenberg (.txt)
 * - Lưu ảnh bìa cục bộ vào /public/covers/<slug>.jpg (không hotlink)
 * - Lưu vào SQLite (data/sachhay247.db), idempotent theo slug/source_url
 */

const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const config = require('../config');
const { getDb, DB_PATH, generatePublicId } = require('../db/database');

const SEED_LIST_PATH = path.join(config.ROOT_DIR, 'seed-list.json');
const COVERS_DIR = config.COVERS_DIR;
const COVERS_PUBLIC_PATH = config.COVERS_PUBLIC_PATH;
const REQUEST_DELAY_MS = 500;
const MAX_RETRIES = 3;
const USER_AGENT = `SachHay247-Seeder/1.0 (${config.BASE_URL}; public-domain-books)`;

const GRADIENTS = [
  'linear-gradient(135deg, #475C32 0%, #7C9461 100%)',
  'linear-gradient(135deg, #2C3A1E 0%, #5B7342 100%)',
  'linear-gradient(135deg, #7C2D12 0%, #B45309 100%)',
  'linear-gradient(135deg, #1E3A8A 0%, #3B82F6 100%)',
  'linear-gradient(135deg, #374151 0%, #6B7280 100%)',
  'linear-gradient(135deg, #3F6212 0%, #84CC16 100%)',
  'linear-gradient(135deg, #0C4A6E 0%, #0284C7 100%)',
  'linear-gradient(135deg, #312E81 0%, #4F46E5 100%)'
];

let googleRateLimited = false;
let lastRequestAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function politeFetch(url, options = {}, retries = MAX_RETRIES) {
  const now = Date.now();
  const wait = REQUEST_DELAY_MS - (now - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 18000);
      const res = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          ...(options.headers || {})
        }
      });
      clearTimeout(timeout);

      if (res.status === 429) {
        return res;
      }
      if (res.ok || res.status === 404) {
        return res;
      }
      if (attempt < retries) {
        await sleep(REQUEST_DELAY_MS * attempt * 2);
      } else {
        return res;
      }
    } catch (err) {
      if (attempt === retries) throw err;
      await sleep(REQUEST_DELAY_MS * attempt * 2);
    }
  }
  return null;
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function countWords(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean).length;
}

function stripHtmlAndWiki(html) {
  if (!html) return '';
  let text = String(html);
  // Xóa script, style, phần điều hướng wikisource, mục sửa
  text = text.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  text = text.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  text = text.replace(/<table[\s\S]*?<\/table>/gi, '\n');
  text = text.replace(/<span[^>]*class="[^"]*mw-editsection[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '');
  text = text.replace(/<div[^>]*class="[^"]*(?:ws-noexport|navbox|toc|headertemplate)[^"]*"[^>]*>[\s\S]*?<\/div>/gi, '');
  text = text.replace(/<sup[^>]*>[\s\S]*?<\/sup>/gi, '');
  // Giữ ngắt đoạn
  text = text.replace(/<\/(p|div|h[1-6]|li|br|blockquote)>/gi, '\n\n');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<[^>]+>/g, '');
  // Giải mã HTML entities cơ bản
  text = text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#8217;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"')
    .replace(/&#8212;/g, '—');
  // Bỏ thẻ wiki còn sót
  text = text.replace(/\{\{[\s\S]*?\}\}/g, '');
  text = text.replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1');
  return normalizeNewlines(text);
}

function normalizeNewlines(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanGutenbergText(raw) {
  let text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Cắt bỏ header license của Project Gutenberg
  const startMatch = text.match(/\*{3}\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*{3}/i);
  if (startMatch) {
    text = text.slice(startMatch.index + startMatch[0].length);
  }

  // Cắt bỏ footer license của Project Gutenberg
  const endMatch = text.match(/\*{3}\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*{3}/i);
  if (endMatch) {
    text = text.slice(0, endMatch.index);
  }

  // Bỏ ghi chú [Illustration...] và trang sản xuất
  text = text.replace(/\[Illustration[^\]]*\]/gi, '');
  text = text.replace(/Produced by[^\n]*\n/gi, '');

  // Gộp dòng ngắt cứng (hard-wrap 72 ký tự) bên trong cùng 1 đoạn văn
  const paragraphs = text.split(/\n{2,}/).map((para) => {
    const trimmed = para.trim();
    if (!trimmed) return '';
    // Giữ nguyên dòng tiêu đề ngắn
    if (trimmed.length < 90 && !trimmed.includes('\n')) return trimmed;
    return trimmed.replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ');
  });

  return paragraphs.filter(Boolean).join('\n\n').trim();
}

function chunkByWords(text, targetWords = 1650, maxChapters = 35) {
  const rawParas = normalizeNewlines(text).split(/\n{2,}/).filter((p) => p.trim().length > 0);
  // Nếu có 1 đoạn thơ quá dài (VD: toàn bộ Truyện Kiều trong 1 thẻ .poem p), tách theo từng cụm 2 dòng thơ
  const paragraphs = [];
  for (const p of rawParas) {
    if (countWords(p) > targetWords && p.includes('\n')) {
      const lines = p.split('\n').filter((l) => l.trim().length > 0);
      for (let i = 0; i < lines.length; i += 2) {
        paragraphs.push(lines.slice(i, i + 2).join('\n'));
      }
    } else {
      paragraphs.push(p);
    }
  }

  const chapters = [];
  let currentParas = [];
  let currentWords = 0;

  for (const para of paragraphs) {
    const w = countWords(para);
    if (currentWords >= targetWords && currentParas.length > 0) {
      chapters.push({
        index: chapters.length + 1,
        title: `Chương ${chapters.length + 1}`,
        content: currentParas.join('\n\n')
      });
      if (chapters.length >= maxChapters) break;
      currentParas = [para];
      currentWords = w;
    } else {
      currentParas.push(para);
      currentWords += w;
    }
  }

  if (currentParas.length > 0 && chapters.length < maxChapters) {
    if (chapters.length > 0 && currentWords < 400) {
      // Gộp đoạn cuối quá ngắn vào chương trước
      chapters[chapters.length - 1].content += '\n\n' + currentParas.join('\n\n');
    } else {
      chapters.push({
        index: chapters.length + 1,
        title: `Chương ${chapters.length + 1}`,
        content: currentParas.join('\n\n')
      });
    }
  }

  return chapters;
}

function splitIntoChapters(fullText, maxChapters = 35) {
  const clean = normalizeNewlines(fullText);
  const totalWords = countWords(clean);
  if (totalWords < 100) return [];

  // Ưu tiên tách theo tiêu đề Chương / Chapter / CHAPTER / Hồi / Phần
  const headingRegex = /^(?:CHƯƠNG|Chương|CHAPTER|Chapter|HỒI|Hồi|PHẦN|Phần|BOOK|Book|STAVE|Stave)\s+[0-9IVXLCDM]+(?:[\s.:\-—]+[^\n]{0,80})?$/;
  const paragraphs = clean.split(/\n{2,}/);
  const rawSections = [];
  let currentTitle = null;
  let currentParas = [];

  for (const para of paragraphs) {
    const firstLine = para.trim();
    if (firstLine.length <= 100 && headingRegex.test(firstLine)) {
      if (currentTitle && currentParas.length > 0) {
        rawSections.push({ title: currentTitle, content: currentParas.join('\n\n') });
      }
      currentTitle = firstLine;
      currentParas = [];
    } else if (currentTitle) {
      currentParas.push(firstLine);
    }
  }
  if (currentTitle && currentParas.length > 0) {
    rawSections.push({ title: currentTitle, content: currentParas.join('\n\n') });
  }

  // Lọc bỏ các mục Mục lục giả (nội dung quá ngắn < 120 từ)
  const validSections = rawSections.filter((s) => countWords(s.content) >= 120);

  let chapters = [];
  if (validSections.length >= 3) {
    // Gộp các chương mở đầu nếu chương 1 quá ngắn (< 1.000 từ) để đảm bảo đọc thử đủ dài
    let i = 0;
    while (i < validSections.length && chapters.length < maxChapters) {
      let title = validSections[i].title;
      let content = validSections[i].content;
      while (
        chapters.length === 0 &&
        countWords(content) < 1100 &&
        i + 1 < validSections.length - 2
      ) {
        i += 1;
        content += `\n\n${validSections[i].title}\n\n${validSections[i].content}`;
      }
      chapters.push({
        index: chapters.length + 1,
        title,
        content
      });
      i += 1;
    }
  } else {
    // Không có tiêu đề chương rõ ràng -> cắt theo ~1.650 từ tại ranh giới đoạn văn
    const target = totalWords >= 4500 ? 1650 : Math.max(500, Math.floor(totalWords / 3));
    chapters = chunkByWords(clean, target, maxChapters);
  }

  return chapters.map((ch, idx) => ({
    index: idx + 1,
    title: ch.title || `Chương ${idx + 1}`,
    content: ch.content.trim(),
    word_count: countWords(ch.content),
    is_free: idx < 2 ? 1 : 0 // Cố định chương 1-2 miễn phí, còn lại khóa
  }));
}

// 1. Lấy metadata & URL bìa từ Google Books API (ưu tiên langRestrict=vi) + Open Library dự phòng
async function fetchMetadataAndCoverUrl(item) {
  const meta = {
    description: '',
    publisher: item.source_type === 'wikisource' ? 'Wikisource Tiếng Việt' : 'Project Gutenberg',
    publishYear: 1900,
    pages: 280,
    coverCandidates: []
  };

  // Nguồn 1: Google Books API
  if (!googleRateLimited) {
    try {
      const q = encodeURIComponent(item.query_vi || `${item.title} ${item.author}`);
      const url = `https://www.googleapis.com/books/v1/volumes?q=${q}&langRestrict=vi&maxResults=3&printType=books`;
      const res = await politeFetch(url);
      if (res && res.status === 429) {
        googleRateLimited = true;
        console.log('  [Google Books] Gặp giới hạn 429, chuyển sang Open Library & Gutenberg dự phòng.');
      } else if (res && res.ok) {
        const data = await res.json();
        const vol = (data.items || [])[0]?.volumeInfo;
        if (vol) {
          if (vol.description) meta.description = stripHtmlAndWiki(vol.description).slice(0, 900);
          if (vol.publisher) meta.publisher = vol.publisher;
          if (vol.publishedDate) {
            const yr = parseInt(String(vol.publishedDate).slice(0, 4), 10);
            if (yr >= 1500 && yr <= 2026) meta.publishYear = yr;
          }
          if (vol.pageCount && vol.pageCount > 40) meta.pages = vol.pageCount;
          const thumb = vol.imageLinks?.thumbnail || vol.imageLinks?.smallThumbnail;
          if (thumb) {
            meta.coverCandidates.push(
              thumb.replace(/^http:\/\//i, 'https://').replace('&edge=curl', '')
            );
          }
        }
      }
    } catch {
      // Fallback sang Open Library
    }
  }

  // Nguồn 2: Open Library dự phòng
  if (meta.coverCandidates.length === 0 || !meta.description) {
    try {
      const q = encodeURIComponent(`${item.title.replace(/\(.*?\)/g, '').trim()} ${item.author}`);
      const res = await politeFetch(`https://openlibrary.org/search.json?q=${q}&limit=2`);
      if (res && res.ok) {
        const data = await res.json();
        const doc = (data.docs || [])[0];
        if (doc) {
          if (doc.first_publish_year && meta.publishYear === 1900) {
            meta.publishYear = doc.first_publish_year;
          }
          if (doc.number_of_pages_median && meta.pages === 280) {
            meta.pages = doc.number_of_pages_median;
          }
          if (doc.cover_i) {
            meta.coverCandidates.push(`https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`);
          }
        }
      }
    } catch {
      // Bỏ qua nếu lỗi mạng
    }
  }

  // Nguồn 3: Ảnh bìa chuẩn từ Project Gutenberg (nếu là sách Gutenberg)
  if (item.source_type === 'gutenberg' && item.gutenberg_id) {
    meta.coverCandidates.push(
      `https://www.gutenberg.org/cache/epub/${item.gutenberg_id}/pg${item.gutenberg_id}.cover.medium.jpg`
    );
  }

  return meta;
}

// Tải ảnh bìa về thư mục COVERS_DIR từ config (không hotlink)
async function downloadCoverLocally(slug, candidates) {
  fs.mkdirSync(COVERS_DIR, { recursive: true });
  const localFile = path.join(COVERS_DIR, `${slug}.jpg`);
  const publicPath = `${COVERS_PUBLIC_PATH}/${slug}.jpg`;

  // Idempotent: nếu đã tải hợp lệ rồi thì dùng lại luôn
  if (fs.existsSync(localFile) && fs.statSync(localFile).size > 1500) {
    return publicPath;
  }

  for (const url of candidates) {
    if (!url) continue;
    try {
      const res = await politeFetch(url);
      if (!res || !res.ok) continue;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('image')) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      // Tránh ảnh rỗng 1x1 của Open Library
      if (buf.length < 1500) continue;
      fs.writeFileSync(localFile, buf);
      return publicPath;
    } catch {
      // Thử candidate tiếp theo
    }
  }

  return '';
}

// Các selector rác trên Wikisource cần xóa trước khi trích xuất nội dung
const WIKISOURCE_REMOVE_SELECTORS = [
  '.ws-noexport',
  '.licenseContainer',
  '.sisterproject',
  '.navbox',
  '.metadata',
  '.mw-editsection',
  '.noprint',
  '.toc',
  'table.infobox',
  '.ambox',
  'sup.reference',
  '.reflist',
  'style',
  'script',
  '.headertemplate',
  '#headerContainer',
  '.ws-header',
  '.ws-summary',
  '.mw-empty-elt'
].join(', ');

// Regex lọc bỏ đoạn giới thiệu / bản quyền / trích dẫn Wikipedia / chú thích dịch thuật
const WIKISOURCE_JUNK_PATTERNS = [
  /thông tin về bản này/i,
  /các dự án wiki khác/i,
  /trích dẫn từ[\s\S]*wikipedia/i,
  /bách khoa toàn thư mở/i,
  /thuộc phạm vi công cộng/i,
  /^bản gốc:?$/i,
  /^bản gốc:\s*/i,
  /^xem:?$/i,
  /\([^)]*dịch[^)]*\)/i,
  /wikidata|wikipedia|wikimedia|creative commons/i
];

function stripHanCharacters(text) {
  return String(text || '')
    .replace(/[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]+/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function parseWikisourceHtml(html, { stripHan = false } = {}) {
  if (!html) return '';
  const $ = cheerio.load(html);

  // Chỉ lấy trong .prp-pages-output, nếu không có thì lấy .mw-parser-output
  let $root = $('.prp-pages-output');
  if ($root.length === 0) {
    $root = $('.mw-parser-output');
  }
  if ($root.length === 0) {
    $root = $.root();
  }

  // Xóa toàn bộ phần tử rác trước
  $root.find(WIKISOURCE_REMOVE_SELECTORS).remove();

  // Chuyển <br> thành xuống dòng để giữ cấu trúc thơ (lục bát, song thất lục bát...)
  $root.find('br').replaceWith('\n');

  // Chỉ giữ các thẻ p, .poem p, dd, blockquote (dùng Set tránh lặp node)
  const seenNodes = new Set();
  const paragraphs = [];

  $root.find('p, .poem p, dd, blockquote').each((_, el) => {
    if (seenNodes.has(el)) return;
    seenNodes.add(el);

    // Bỏ qua thẻ con nằm bên trong blockquote đã được chọn
    if ($(el).parents('blockquote').length > 0 && el.tagName !== 'blockquote') {
      return;
    }

    let rawText = $(el).text() || '';
    if (stripHan) {
      rawText = stripHanCharacters(rawText);
    }

    // Chuẩn hóa khoảng trắng từng dòng, giữ ngắt dòng trong thơ
    const cleaned = rawText
      .replace(/\u00A0/g, ' ')
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
      .trim();

    // Bỏ đoạn rỗng, ngắn dưới 15 ký tự, hoặc chỉ chứa số/dấu câu (VD: cột đánh số dòng thơ 5 10 15...)
    if (!cleaned || cleaned.length < 15) return;
    if (!/[a-zA-ZÀ-ỹ]/.test(cleaned)) return;

    // Lọc bỏ đoạn khớp regex rác
    if (WIKISOURCE_JUNK_PATTERNS.some((re) => re.test(cleaned))) return;

    // Bỏ số thứ tự dòng thơ đầu dòng kiểu "5 Lạ gì..." -> "Lạ gì..."
    const finalText = cleaned
      .split('\n')
      .map((line) => line.replace(/^\d+\s+(?=[A-ZÀ-Ỹa-zà-ỹ])/, ''))
      .join('\n')
      .trim();

    if (finalText.length >= 15) {
      paragraphs.push(finalText);
    }
  });

  return paragraphs.join('\n\n').trim();
}

function romanToInt(roman) {
  const map = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  const s = String(roman || '').toUpperCase();
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const cur = map[s[i]] || 0;
    const next = map[s[i + 1]] || 0;
    total += cur < next ? -cur : cur;
  }
  return total;
}

function extractSubpageOrder(title) {
  const numMatch = title.match(/(\d+)/);
  if (numMatch) return Number(numMatch[1]);
  const romanMatch = title.match(/(?:Chương|Hồi|Phần|Quyển|Tập|Mục)\s+([IVXLCDM]+)\b/i);
  if (romanMatch) return romanToInt(romanMatch[1]);
  return 9999;
}

// 2A. Lấy toàn văn từ vi.wikisource.org qua MediaWiki API + cheerio + allpages cho subpages
async function fetchWikisourceFullText(pageTitle, { stripHan = false } = {}) {
  const encoded = encodeURIComponent(pageTitle);
  const parseUrl = `https://vi.wikisource.org/w/api.php?action=parse&page=${encoded}&prop=text&format=json&redirects=1`;
  const res = await politeFetch(parseUrl);
  if (!res || !res.ok) {
    return { text: '', chapters: null, sourceUrl: `https://vi.wikisource.org/wiki/${encoded}` };
  }

  const data = await res.json();
  if (data.error || !data.parse) {
    return { text: '', chapters: null, sourceUrl: `https://vi.wikisource.org/wiki/${encoded}` };
  }

  const canonicalTitle = data.parse.title || pageTitle;
  const sourceUrl = `https://vi.wikisource.org/wiki/${encodeURIComponent(canonicalTitle.replace(/ /g, '_'))}`;

  // Kiểm tra subpages bằng action=query&list=allpages&apprefix=<tên sách>/
  const prefix = encodeURIComponent(`${canonicalTitle}/`);
  const allPagesUrl = `https://vi.wikisource.org/w/api.php?action=query&list=allpages&apprefix=${prefix}&aplimit=50&format=json`;
  let subpages = [];
  try {
    const subListRes = await politeFetch(allPagesUrl);
    if (subListRes && subListRes.ok) {
      const subListData = await subListRes.json();
      subpages = (subListData.query?.allpages || [])
        .map((p) => p.title)
        .filter((t) => t && t.startsWith(`${canonicalTitle}/`))
        .sort((a, b) => {
          const oa = extractSubpageOrder(a);
          const ob = extractSubpageOrder(b);
          if (oa !== ob) return oa - ob;
          return a.localeCompare(b, 'vi');
        })
        .slice(0, 30);
    }
  } catch {
    subpages = [];
  }

  if (subpages.length > 0) {
    const chapters = [];
    for (const subTitle of subpages) {
      try {
        const subUrl = `https://vi.wikisource.org/w/api.php?action=parse&page=${encodeURIComponent(subTitle)}&prop=text&format=json&redirects=1`;
        const subRes = await politeFetch(subUrl);
        if (subRes && subRes.ok) {
          const subData = await subRes.json();
          const cleaned = parseWikisourceHtml(subData.parse?.text?.['*'] || '', { stripHan });
          if (countWords(cleaned) >= 40) {
            const shortHeading = subTitle.replace(`${canonicalTitle}/`, '').trim();
            chapters.push({
              title: shortHeading || `Chương ${chapters.length + 1}`,
              content: cleaned
            });
          }
        }
      } catch {
        // Bỏ qua subpage lỗi
      }
    }

    if (chapters.length > 0) {
      const combinedText = chapters.map((c) => c.content).join('\n\n');
      return { text: combinedText, chapters, sourceUrl };
    }
  }

  // Không có subpages -> parse trực tiếp trang chính bằng cheerio
  const mainText = parseWikisourceHtml(data.parse.text?.['*'] || '', { stripHan });
  return { text: mainText, chapters: null, sourceUrl };
}

// 2B. Lấy toàn văn .txt từ Project Gutenberg
async function fetchGutenbergFullText(gutenbergId) {
  const sourceUrl = `https://www.gutenberg.org/ebooks/${gutenbergId}`;
  const urls = [
    `https://www.gutenberg.org/cache/epub/${gutenbergId}/pg${gutenbergId}.txt`,
    `https://www.gutenberg.org/files/${gutenbergId}/${gutenbergId}-0.txt`
  ];

  for (const url of urls) {
    try {
      const res = await politeFetch(url);
      if (res && res.ok) {
        const raw = await res.text();
        if (raw && raw.length > 2000) {
          return { text: cleanGutenbergText(raw), sourceUrl };
        }
      }
    } catch {
      // Thử URL dự phòng
    }
  }

  return { text: '', sourceUrl };
}

// Sinh dữ liệu thương mại theo yêu cầu (ebook 29k-99k làm tròn nghìn, sách giấy ~x2, kho 10-100, rating 4.0-4.9)
function generateCommercialData(slug, index) {
  const h = hashSeed(slug);
  const ebookPrice = (29 + (h % 71)) * 1000; // 29.000 - 99.000đ
  const multiplier = 1.85 + ((h % 31) / 100); // 1.85x - 2.15x (~2x)
  const physicalPrice = Math.round((ebookPrice * multiplier) / 1000) * 1000;
  const discountPercent = 15 + (h % 16); // 15% - 30%
  const originalEbookPrice = Math.round((ebookPrice / (1 - discountPercent / 100)) / 1000) * 1000;
  const originalPhysicalPrice = Math.round((physicalPrice / (1 - discountPercent / 100)) / 1000) * 1000;
  const stock = 10 + (h % 91); // 10 - 100
  const rating = Number((4.0 + (h % 10) * 0.1).toFixed(1)); // 4.0 - 4.9
  const reviewsCount = 40 + (h % 460);
  const soldCount = 25 + (h % 550);
  const isFlashSale = index < 8 ? 1 : 0;

  return {
    ebookPrice,
    physicalPrice,
    originalEbookPrice,
    originalPhysicalPrice,
    discountPercent,
    stock,
    rating,
    reviewsCount,
    soldCount,
    isFlashSale,
    coverGradient: GRADIENTS[h % GRADIENTS.length]
  };
}

async function runSeed() {
  console.log('====================================================================');
  console.log('  SáchHay247 — Bắt đầu nạp dữ liệu sách hợp pháp (Public Domain)');
  console.log(`  Database: ${DB_PATH}`);
  console.log('====================================================================\n');

  const db = getDb();
  const seedList = JSON.parse(fs.readFileSync(SEED_LIST_PATH, 'utf8'));

  const upsertBookStmt = db.prepare(`
    INSERT INTO books (
      id, public_id, slug, title, author, category, publisher, publish_year, pages,
      rating, reviews_count, stock, original_physical_price, physical_price,
      original_ebook_price, ebook_price, discount_percent, sold_count,
      is_flash_sale, cover_image, cover_gradient, short_desc, description,
      source_url, license, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, CURRENT_TIMESTAMP
    )
    ON CONFLICT(slug) DO UPDATE SET
      title = excluded.title,
      author = excluded.author,
      category = excluded.category,
      publisher = excluded.publisher,
      publish_year = excluded.publish_year,
      pages = excluded.pages,
      cover_image = CASE WHEN excluded.cover_image != '' THEN excluded.cover_image ELSE books.cover_image END,
      short_desc = excluded.short_desc,
      description = excluded.description,
      source_url = excluded.source_url,
      license = excluded.license,
      updated_at = CURRENT_TIMESTAMP
  `);

  const upsertChapterStmt = db.prepare(`
    INSERT INTO chapters (public_id, book_id, chapter_index, title, content, word_count, is_free)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(book_id, chapter_index) DO UPDATE SET
      title = excluded.title,
      content = excluded.content,
      word_count = excluded.word_count,
      is_free = excluded.is_free
  `);

  const deleteExcessChaptersStmt = db.prepare(`
    DELETE FROM chapters WHERE book_id = ? AND chapter_index > ?
  `);

  const deleteAllChaptersStmt = db.prepare(`
    DELETE FROM chapters WHERE book_id = ?
  `);

  const summary = {
    succeeded: [],
    failed: [],
    missingCover: [],
    missingFullText: [],
    tooShort: [],
    ch1Previews: []
  };

  // Cho phép chạy nhanh riêng Wikisource với `node scripts/seed.js --wikisource-only` nếu muốn
  const wikisourceOnly = process.argv.includes('--wikisource-only');
  const activeList = wikisourceOnly
    ? seedList.filter((b) => b.source_type === 'wikisource')
    : seedList;

  for (let i = 0; i < activeList.length; i++) {
    const item = activeList[i];
    const tag = `[${String(i + 1).padStart(2, '0')}/${activeList.length}]`;
    process.stdout.write(`${tag} Đang xử lý "${item.title}" (${item.source_type})... `);

    try {
      // 1. Metadata + tải ảnh bìa cục bộ
      const meta = await fetchMetadataAndCoverUrl(item);
      const localCover = await downloadCoverLocally(item.slug, meta.coverCandidates);

      // 2. Lấy toàn văn từ nguồn hợp pháp
      let fullTextResult = { text: '', chapters: null, sourceUrl: '' };
      if (item.source_type === 'wikisource') {
        fullTextResult = await fetchWikisourceFullText(item.wikisource_title, {
          stripHan: Boolean(item.stripHan)
        });
      } else if (item.source_type === 'gutenberg') {
        fullTextResult = await fetchGutenbergFullText(item.gutenberg_id);
      }

      const totalWords = countWords(fullTextResult.text);
      const isTooShort = totalWords < 800;

      // Nếu nguồn quá ngắn (< 800 từ): ghi log rõ ràng, bỏ qua lưu chương & xóa chương rác cũ nếu có
      let chapters = [];
      if (!isTooShort) {
        if (Array.isArray(fullTextResult.chapters) && fullTextResult.chapters.length > 0) {
          chapters = fullTextResult.chapters.map((ch, idx) => ({
            index: idx + 1,
            title: ch.title || `Chương ${idx + 1}`,
            content: ch.content.trim(),
            word_count: countWords(ch.content),
            is_free: idx < 2 ? 1 : 0
          }));
        } else {
          chapters = splitIntoChapters(fullTextResult.text, 30);
        }
      }

      const commercial = generateCommercialData(item.slug, i);
      const description =
        meta.description ||
        `Tác phẩm kinh điển "${item.title}" của tác giả ${item.author} (${item.category}), phát hành hợp pháp thuộc phạm vi Công cộng (Public Domain).`;
      const shortDesc =
        description.length > 140 ? description.slice(0, 138).trim() + '...' : description;

      const estimatedPages =
        totalWords > 0
          ? Math.max(80, Math.round(totalWords / 280))
          : meta.pages;

      // 3. Upsert vào SQLite (idempotent theo slug, giữ nguyên public_id nếu đã có)
      upsertBookStmt.run(
        item.slug,
        generatePublicId(10),
        item.slug,
        item.title,
        item.author,
        item.category,
        meta.publisher,
        meta.publishYear,
        estimatedPages,
        commercial.rating,
        commercial.reviewsCount,
        commercial.stock,
        commercial.originalPhysicalPrice,
        commercial.physicalPrice,
        commercial.originalEbookPrice,
        commercial.ebookPrice,
        commercial.discountPercent,
        commercial.soldCount,
        commercial.isFlashSale,
        localCover,
        commercial.coverGradient,
        shortDesc,
        description,
        fullTextResult.sourceUrl || '',
        'Public Domain'
      );

      if (isTooShort || chapters.length === 0) {
        // Không lưu chương rỗng / rác; xóa chương cũ nếu từng có
        deleteAllChaptersStmt.run(item.slug);
        summary.tooShort.push(`${item.slug} (${totalWords} từ)`);
        summary.missingFullText.push(item.slug);
        if (!localCover) summary.missingCover.push(item.slug);
        console.log(`NGUỒN QUÁ NGẮN/THIẾU (${totalWords} từ, bỏ qua lưu chương, bìa=${localCover ? '✓' : 'thiếu'})`);
        continue;
      }

      for (const ch of chapters) {
        upsertChapterStmt.run(
          generatePublicId(10),
          item.slug,
          ch.index,
          ch.title,
          ch.content,
          ch.word_count,
          ch.is_free
        );
      }
      deleteExcessChaptersStmt.run(item.slug, chapters.length);

      if (!localCover) summary.missingCover.push(item.slug);

      summary.succeeded.push(item.slug);
      const ch1Words = chapters[0] ? chapters[0].word_count : 0;
      if (chapters[0]) {
        summary.ch1Previews.push({
          slug: item.slug,
          title: item.title,
          source: item.source_type,
          preview: chapters[0].content.slice(0, 300).replace(/\n+/g, ' / ')
        });
      }
      console.log(
        `OK (${chapters.length} chương, Ch1=${ch1Words} từ, bìa=${localCover ? '✓' : 'thiếu'})`
      );
    } catch (err) {
      summary.failed.push({ slug: item.slug, error: err.message });
      console.log(`THẤT BẠI (${err.message})`);
    }
  }

  // Đảm bảo tài khoản demo sở hữu sẵn 1 cuốn để kiểm thử mở khóa
  const demoBook = db.prepare(`SELECT id FROM books WHERE slug = 'pride-and-prejudice'`).get();
  if (demoBook) {
    db.prepare(`INSERT OR IGNORE INTO user_library (user_id, book_id) VALUES ('user-demo', ?)`).run(
      demoBook.id
    );
  }

  // 4. In thống kê sau khi chạy
  const totalBooks = db.prepare('SELECT COUNT(*) AS cnt FROM books').get().cnt;
  const totalChapters = db.prepare('SELECT COUNT(*) AS cnt FROM chapters').get().cnt;
  const totalFreeChapters = db.prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE is_free = 1').get().cnt;
  const totalLockedChapters = db.prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE is_free = 0').get().cnt;

  console.log('\n==================== THỐNG KÊ SAU KHI SEED ====================');
  console.log(`- Tổng số sách trong DB    : ${totalBooks}`);
  console.log(`- Tổng số chương           : ${totalChapters}`);
  console.log(`- Số chương đọc thử (free) : ${totalFreeChapters}`);
  console.log(`- Số chương bị khóa        : ${totalLockedChapters}`);
  console.log(`- Thành công / Thất bại    : ${summary.succeeded.length} / ${summary.failed.length}`);
  console.log(
    `- Sách thiếu ảnh bìa (${summary.missingCover.length})   : ${
      summary.missingCover.length ? summary.missingCover.join(', ') : 'Không có'
    }`
  );
  console.log(
    `- NGUỒN QUÁ NGẮN/THIẾU (<800 từ) (${summary.tooShort.length}): ${
      summary.tooShort.length ? summary.tooShort.join(', ') : 'Không có'
    }`
  );
  if (summary.failed.length > 0) {
    console.log('- Chi tiết lỗi:');
    summary.failed.forEach((f) => console.log(`  * ${f.slug}: ${f.error}`));
  }

  console.log('\n========== KIỂM TRA 300 KÝ TỰ ĐẦU CHƯƠNG 1 MỖI SÁCH ==========');
  for (const p of summary.ch1Previews) {
    console.log(`\n[${p.slug}] (${p.source}) — ${p.title}:`);
    console.log(`  "${p.preview}"`);
  }
  console.log('\n===============================================================\n');
}

runSeed().catch((err) => {
  console.error('Lỗi nghiêm trọng khi chạy seed:', err);
  process.exit(1);
});
