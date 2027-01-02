import type {
  IdMaskRule,
  MaskRule,
  MaskStyle,
  NameRedactionBox,
  NormalizedBox,
  RedactionCategory,
} from '../types/scanner';
import { withOcrWorker } from './tesseractPool';

const GEMINI_KEY_STORAGE = 'smartscan_gemini_api_key';

export function getGeminiApiKey(): string {
  try {
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function setGeminiApiKey(key: string): void {
  try {
    const clean = key.trim();
    if (!clean) {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
    } else {
      localStorage.setItem(GEMINI_KEY_STORAGE, clean);
    }
  } catch {
    // ignore storage errors
  }
}

export interface RedactionTargets {
  name: boolean;
  cccd: boolean;
  phone: boolean;
}

export interface SimpleOcrWord {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface SimpleOcrLine {
  text: string;
  words: SimpleOcrWord[];
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function normalizeTextAscii(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function uidRedaction(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Formats a Vietnamese full name according to the selected masking rule.
 * Example (keep_first_letter): "NGUYỄN VĂN DƯƠNG" -> "NGUYỄN VĂN D...."
 */
export function formatMaskedName(fullName: string, rule: MaskRule): string {
  const clean = fullName.trim().replace(/\s+/g, ' ');
  if (!clean) return '....';
  if (rule === 'hide_full_name') return '........';

  const parts = clean.split(' ');
  const last = parts[parts.length - 1];
  const prefix = parts.slice(0, -1).join(' ');

  if (rule === 'hide_given_name') {
    return prefix ? `${prefix} ....` : '....';
  }

  // keep_first_letter: preserve first grapheme of last word
  const firstChar = Array.from(last)[0] || '';
  return prefix ? `${prefix} ${firstChar}....` : `${firstChar}....`;
}

/**
 * Formats a CCCD / CMND / Phone number according to the selected ID masking rule.
 */
export function formatMaskedId(value: string, idRule: IdMaskRule): string {
  const clean = value.trim().replace(/\s+/g, ' ');
  const digits = clean.replace(/\D/g, '');
  const len = Math.max(6, digits.length || clean.length);
  if (idRule === 'keep_first_3' && digits.length >= 6) {
    return `${digits.slice(0, 3)}${'.'.repeat(Math.max(4, digits.length - 3))}`;
  }
  return '.'.repeat(Math.min(12, len));
}

export function computeMaskedText(
  category: RedactionCategory,
  fullName: string,
  nameRule: MaskRule,
  idRule: IdMaskRule
): string {
  if (category === 'name') return formatMaskedName(fullName, nameRule);
  if (category === 'cccd' || category === 'phone') {
    return formatMaskedId(fullName, idRule);
  }
  return '........';
}

/**
 * Computes the maskBox from fullBox and text length ratios for a name, CCCD, or phone number.
 */
export function computeMaskBoxForItem(
  category: RedactionCategory,
  fullName: string,
  fullBox: NormalizedBox,
  nameRule: MaskRule,
  idRule: IdMaskRule
): NormalizedBox {
  const padY = 0.002;
  const padX = 0.003;
  const y = clamp01(fullBox.y - padY);
  const h = clamp01(Math.min(1 - y, fullBox.h + padY * 2));

  if (category === 'manual' || category === 'cccd' || category === 'phone') {
    if (category === 'manual' || idRule === 'hide_all') {
      const x = clamp01(fullBox.x - padX);
      const w = clamp01(Math.min(1 - x, fullBox.w + padX * 2));
      return { x, y, w, h };
    }
    // keep_first_3
    const digits = fullName.replace(/\D/g, '');
    const totalLen = Math.max(4, digits.length);
    const keepRatio = Math.min(0.45, Math.max(0.2, 3.15 / totalLen));
    const startX = clamp01(fullBox.x + fullBox.w * keepRatio);
    const endX = clamp01(fullBox.x + fullBox.w + padX);
    return { x: startX, y, w: Math.max(0.015, endX - startX), h };
  }

  // Name category
  const clean = fullName.trim().replace(/\s+/g, ' ');
  if (!clean || nameRule === 'hide_full_name') {
    const x = clamp01(fullBox.x - padX);
    const w = clamp01(Math.min(1 - x, fullBox.w + padX * 2));
    return { x, y, w, h };
  }

  const parts = clean.split(' ');
  const last = parts[parts.length - 1];
  const prefix = parts.slice(0, -1).join(' ');
  const totalChars = Math.max(1, Array.from(clean).length);

  if (nameRule === 'hide_given_name') {
    const keepChars = prefix ? Array.from(prefix).length + 0.6 : 0;
    const keepRatio = clamp01(keepChars / totalChars);
    const startX = clamp01(fullBox.x + fullBox.w * keepRatio);
    const endX = clamp01(fullBox.x + fullBox.w + padX);
    return { x: startX, y, w: Math.max(0.015, endX - startX), h };
  }

  // keep_first_letter: keep prefix + space + first letter of last word
  const lastLen = Math.max(1, Array.from(last).length);
  const keepChars = prefix
    ? Array.from(prefix).length + 1 + (lastLen > 1 ? 1.1 : 1)
    : lastLen > 1
      ? 1.1
      : 1;
  const keepRatio = Math.min(0.92, clamp01(keepChars / totalChars));
  const startX = clamp01(fullBox.x + fullBox.w * keepRatio);
  const endX = clamp01(fullBox.x + fullBox.w + padX);
  return { x: startX, y, w: Math.max(0.012, endX - startX), h };
}

function boxFrom2D(arr: number[] | undefined): NormalizedBox | null {
  if (!Array.isArray(arr) || arr.length !== 4) return null;
  const [ymin, xmin, ymax, xmax] = arr.map(Number);
  if ([ymin, xmin, ymax, xmax].some((n) => Number.isNaN(n))) return null;
  const x = clamp01(Math.min(xmin, xmax) / 1000);
  const y = clamp01(Math.min(ymin, ymax) / 1000);
  const w = clamp01(Math.abs(xmax - xmin) / 1000);
  const h = clamp01(Math.abs(ymax - ymin) / 1000);
  if (w < 0.008 || h < 0.006) return null;
  return { x, y, w, h };
}

function stripDataUrlBase64(dataUrl: string): { mimeType: string; data: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { mimeType: 'image/jpeg', data: dataUrl };
}

/**
 * Uses Gemini 2.5 Flash Vision API to detect BOTH handwritten and printed
 * personal names, CCCD/CMND numbers, and phone numbers with tight bounding boxes.
 */
export async function detectSensitiveWithGemini(
  imageDataUrl: string,
  apiKey: string,
  targets: RedactionTargets,
  nameRule: MaskRule,
  idRule: IdMaskRule
): Promise<NameRedactionBox[]> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('Vui lòng nhập Gemini API Key để quét chữ viết tay & đánh máy bằng AI.');
  }

  const wantedList: string[] = [];
  if (targets.name) {
    wantedList.push(
      `- "name": ALL personal full names (họ và tên người), both HANDWRITTEN and PRINTED/TYPED. Strictly EXCLUDE: (1) street/ward/district/province addresses (e.g. DO NOT redact "Số 583 Ngô Gia Tự", "Số 72 Đằng Hải", "Phường Thị Cầu"), (2) bank branches (e.g. "Chi nhánh Ngô Quyền"), (3) company/agency/brand/product names (e.g. "Công ty TNHH...", "UBND", "Nhựa Tiền Phong"), (4) document titles and job titles (e.g. "Chức vụ: Nhân viên kinh doanh"). On multi-column lines like "Đại diện: Phạm Văn Thắng   Chức vụ: Nhân viên", full_box_2d MUST cover ONLY "Phạm Văn Thắng" (NEVER include "Chức"!). For each name, provide "full_box_2d" (covering the whole name value, NOT the label like "Họ và tên:" or "Đại diện:") and "tail_box_2d" (covering ONLY the characters AFTER the first letter of the given/last word, e.g. for "Phạm Văn Thắng", tail_box_2d covers ONLY "hắng"; for "NGUYỄN VĂN DƯƠNG", tail_box_2d covers ONLY "ƯƠNG").`
    );
  }
  if (targets.cccd) {
    wantedList.push(
      `- "cccd": ALL Vietnamese Citizen ID (CCCD - 12 digits), old ID (CMND - 9 digits), or personal ID numbers, both HANDWRITTEN and PRINTED/TYPED. Provide "full_box_2d" covering ONLY the digits (NOT labels like "Số CCCD:").`
    );
  }
  if (targets.phone) {
    wantedList.push(
      `- "phone": ALL Vietnamese phone numbers (typically 10 digits starting with 0 or +84), both HANDWRITTEN and PRINTED/TYPED. Provide "full_box_2d" covering ONLY the phone number digits.`
    );
  }

  if (wantedList.length === 0) return [];

  const prompt = `You are an expert Vietnamese document privacy/PII redaction detector.
Inspect this scanned Vietnamese document carefully and locate every sensitive item requested below.

Items to detect:
${wantedList.join('\n')}

Return ONLY a valid JSON array (no markdown fences) where each object has:
{
  "category": "name" | "cccd" | "phone",
  "text": "exact text read from image",
  "isHandwritten": true | false,
  "full_box_2d": [ymin, xmin, ymax, xmax],
  "tail_box_2d": [ymin, xmin, ymax, xmax] | null
}

Coordinates MUST be integers on a 0..1000 scale relative to the image height/width.
If nothing is found, return [].`;

  const { mimeType, data } = stripDataUrlBase64(imageDataUrl);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(cleanKey)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      res.status === 400 || res.status === 403
        ? 'API Key Gemini không hợp lệ hoặc đã hết hạn. Vui lòng kiểm tra lại.'
        : `Lỗi gọi Gemini AI (${res.status}): ${errText.slice(0, 140)}`
    );
  }

  const json = await res.json();
  const rawText: string =
    json?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';

  let parsed: unknown;
  try {
    const cleaned = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('Không đọc được kết quả JSON từ Gemini AI. Hãy thử quét lại.');
  }

  if (!Array.isArray(parsed)) return [];

  const results: NameRedactionBox[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const cat = obj.category as RedactionCategory;
    if (cat !== 'name' && cat !== 'cccd' && cat !== 'phone') continue;
    if (cat === 'name' && !targets.name) continue;
    if (cat === 'cccd' && !targets.cccd) continue;
    if (cat === 'phone' && !targets.phone) continue;

    const text = String(obj.text || '').trim();
    if (!text) continue;
    const fullBox = boxFrom2D(obj.full_box_2d as number[] | undefined);
    if (!fullBox) continue;

    let maskBox: NormalizedBox | null = null;
    if (cat === 'name' && nameRule === 'keep_first_letter') {
      const candidateTail = boxFrom2D(obj.tail_box_2d as number[] | undefined);
      if (
        candidateTail &&
        candidateTail.x >= fullBox.x - 0.01 &&
        candidateTail.x < fullBox.x + fullBox.w &&
        candidateTail.x + candidateTail.w <= fullBox.x + fullBox.w + 0.04
      ) {
        maskBox = {
          x: clamp01(candidateTail.x - 0.002),
          y: clamp01(Math.min(fullBox.y, candidateTail.y) - 0.002),
          w: clamp01(Math.min(1 - candidateTail.x, candidateTail.w + 0.006)),
          h: clamp01(Math.max(fullBox.h, candidateTail.h) + 0.004),
        };
      }
    }

    if (!maskBox) {
      maskBox = computeMaskBoxForItem(cat, text, fullBox, nameRule, idRule);
    }

    results.push({
      id: uidRedaction(`ai_${cat}`),
      category: cat,
      fullName: text,
      maskedText: computeMaskedText(cat, text, nameRule, idRule),
      source: 'ai',
      isHandwritten: Boolean(obj.isHandwritten),
      fullBox,
      maskBox,
      enabled: true,
    });
  }

  return results;
}

// Common Vietnamese family names (normalized ASCII lowercase) for offline OCR matching
const VIETNAMESE_SURNAMES = new Set([
  'nguyen', 'tran', 'le', 'pham', 'hoang', 'huynh', 'phan', 'vu', 'vo',
  'dang', 'bui', 'do', 'ho', 'ngo', 'duong', 'ly', 'dao', 'dinh', 'doan',
  'trinh', 'mai', 'luong', 'truong', 'cao', 'phung', 'ta', 'to', 'chu',
  'vuong', 'thai', 'chau', 'ha', 'luu', 'kieu', 'quach', 'tang', 'nghiem',
  'bach', 'lai', 'la', 'giang', 'tong', 'khong', 'khuong', 'mac', 'trieu',
  'ton', 'nghia', 'nong', 'luc', 'hua', 'lieu', 'dam', 'van', 'trieu',
  'thach', 'doan', 'kim', 'chiem', 'hanh', 'quang', 'vien',
]);

const ORG_STOP_WORDS = [
  'cong ty', 'co phan', 'tnhh', 'ubnd', 'uy ban', 'nhan dan', 'ngan hang',
  'benh vien', 'trung tam', 'so tai', 'chi cuc',
  'viet nam', 'ha noi', 'bac ninh', 'bac giang', 'ho chi minh', 'da nang',
  'hai phong', 'can tho', 'dia chi', 'phuong', 'huyen',
  'thanh pho', 'so hieu',
  'cong hoa', 'xa hoi', 'chu nghia', 'doc lap', 'tu do', 'hanh phuc',
  'bien ban', 'hop dong', 'hoa don',
  'don vi', 'trang thai', 'hang muc', 'kho giay',
  'vu an', 'noi dung', 'quyet dinh', 'ban an', 'toa an', 'phien toa',
  'xet xu', 'hon nhan', 'gia dinh', 'dan su', 'hinh su', 'hanh chinh',
  'nguyen don', 'bi don', 'duong su', 'ket hon', 'chung song', 'khoi kien',
  'thuong tru', 'tam tru', 'vang mat', 'dong ky', 'dong vuong', 'yen the',
];

function isOrgOrNonNamePhrase(normName: string): boolean {
  const cleaned = normName.replace(/\s+/g, ' ').trim();
  return ORG_STOP_WORDS.some((sw) => {
    const re = new RegExp(`(^|\\s)${escapeRegExp(sw.trim())}(\\s|$)`);
    return re.test(cleaned);
  });
}

const HONORIFICS = new Set([
  'ong', 'ba', 'anh', 'chi', 'em', 'chau', 'co', 'chu', 'bac',
]);

const NAME_LABELS = [
  'ho va ten',
  'ho ten',
  'ten khach hang',
  'khach hang',
  'nguyen don',
  'bi don',
  'nguoi khoi kien',
  'nguoi bi kien',
  'nguoi co quyen loi',
  'nguoi lam chung',
  'nguoi dai dien',
  'nguoi uy quyen',
  'nguoi lam don',
  'nguoi de nghi',
  'nguoi nhan',
  'nguoi giao',
  'nguoi nop',
  'nguoi ky',
  'chu ho',
  'dai dien',
  'ben a',
  'ben b',
  'kinh gui',
  'ong/ba',
  'ong ba',
  'ong',
  'ba',
  'anh',
  'chi',
  'ten',
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesNameLabel(labelPartAscii: string): boolean {
  const cleaned = labelPartAscii.replace(/[^\p{L}\p{N}/\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return false;
  // Avoid matching "noi thuong tru" or "so cccd"
  if (/(thuong tru|tam tru|cho o|dia chi|cccd|cmnd|dien thoai|sdt|ngay sinh|nam sinh|noi sinh|noi cap)/.test(cleaned)) {
    return false;
  }
  return NAME_LABELS.some((lbl) => {
    const re = new RegExp(`(^|\\s)${escapeRegExp(lbl)}(\\s|$)`);
    return re.test(cleaned);
  });
}

function isAllCapsHeadingLine(words: SimpleOcrWord[]): boolean {
  const letterWords = words
    .map((w) => stripPunct(w.text))
    .filter((t) => /^[\p{L}]+$/u.test(t) && t.length >= 2);
  if (letterWords.length < 2) return false;
  const allUpper = letterWords.every((t) => t === t.toUpperCase());
  const joined = words.map((w) => w.text).join(' ').trim();
  return allUpper && /:$/.test(joined) && !/ten|nguyen don|bi don/i.test(normalizeTextAscii(joined));
}

function charVisualWeight(ch: string): number {
  const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/[,.;:'"()\[\]]/.test(ch)) return 0.35;
  if (/[iljtfrI]/.test(base)) return 0.55;
  if (/[MWmw]/.test(base)) return 1.45;
  if (base >= 'A' && base <= 'Z') return 1.35;
  return 0.92;
}

/** Bề rộng chữ cái đầu: lấy sát để không lọt nét của chữ thứ hai. */
function firstLetterFraction(chars: string[], totalWeight: number): number {
  const first = chars[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const narrow = /[BEFKLPSTYĐD]/.test(first) ? 0.94 : 1;
  return (charVisualWeight(chars[0]) * narrow) / totalWeight;
}

function computeKeepFirstLetterBox(
  lastWord: SimpleOcrWord,
  imgW: number,
  imgH: number
): NormalizedBox {
  const lastBox = unionWordBoxes([lastWord], imgW, imgH);
  const chars = Array.from(lastWord.text.trim());
  const totalWeight = chars.reduce((s, c) => s + charVisualWeight(c), 0) || 1;
  const keepFrac =
    chars.length > 0 ? Math.min(0.55, Math.max(0.1, firstLetterFraction(chars, totalWeight))) : 0.24;
  return {
    x: clamp01(lastBox.x + lastBox.w * keepFrac),
    y: clamp01(lastBox.y - 0.002),
    w: clamp01(Math.max(0.014, lastBox.w * (1 - keepFrac) + 0.004)),
    h: clamp01(Math.min(1, lastBox.h + 0.004)),
  };
}

const EXACT_ACCENTED_SURNAMES = new Set([
  'nguyễn', 'trần', 'lê', 'phạm', 'hoàng', 'huỳnh', 'phan', 'vũ', 'võ',
  'đặng', 'bùi', 'đỗ', 'hồ', 'ngô', 'dương', 'lý', 'đào', 'đinh', 'đoàn',
  'trịnh', 'mai', 'lương', 'trương', 'cao', 'phùng', 'tạ', 'tô', 'chu',
  'vương', 'thái', 'châu', 'hà', 'lưu', 'kiều', 'quách', 'tăng', 'nghiêm',
  'bạch', 'lại', 'lã', 'giang', 'tống', 'khổng', 'khương', 'mạc', 'triệu',
  'tôn', 'nông', 'lục', 'hứa', 'liễu', 'đàm', 'thạch', 'kim', 'nguyên',
  'đổ', // OCR occasional tone swap
]);

const FIELD_LABEL_PAIRS = new Set([
  'chuc vu', 'chuc danh', 'sinh nam', 'sinh ngay', 'ngay sinh', 'nam sinh',
  'gioi tinh', 'dan toc', 'quoc tich', 'so cccd', 'so cmnd', 'dien thoai',
  'bo phan', 'don vi', 'noi cap', 'ngay cap', 'dia chi', 'so dien',
  'ma so', 'tai khoan', 'nguoi nhan', 'nguoi giao', 'ghi chu',
]);

function isLikelyVietnameseSurname(rawWord: string, isAllCapsPhrase: boolean): boolean {
  const clean = stripPunct(rawWord);
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (EXACT_ACCENTED_SURNAMES.has(lower)) return true;
  // Allow unaccented ASCII surname ONLY when the phrase is ALL-CAPS (e.g. "LE KHANH TUNG")
  // or the word itself contains no diacritics and is all uppercase.
  if (isAllCapsPhrase) {
    const ascii = normalizeTextAscii(clean);
    if (clean === ascii.toUpperCase() && VIETNAMESE_SURNAMES.has(ascii)) {
      return true;
    }
  }
  return false;
}

function isAddressOrCompanyLine(asciiLine: string): boolean {
  const trimmed = asciiLine.replace(/^[^a-z0-9]+/, '').trim();
  const firstColon = trimmed.indexOf(':');
  const head = firstColon >= 0 ? trimmed.slice(0, firstColon) : trimmed.slice(0, 40);
  if (
    /^(dia chi|dia diem|noi thuong tru|noi tam tru|cho o|noi o|tru so|kho hang|ten cong trinh|cong trinh|stk cong ty|tai khoan cong ty|so tai khoan cong ty|chi nhanh|ten hang|don gia|so luong)\b/.test(
      head
    )
  ) {
    return true;
  }
  if (/(dia chi kho|chi nhanh\s|stk cong ty|tai khoan cong ty)/.test(trimmed)) {
    return true;
  }
  return false;
}

function isGoodsTableLine(rawLine: string, asciiLine: string): boolean {
  if ((rawLine.match(/\|/g) || []).length >= 2) return true;
  if (
    /(pvc-u|pvc\.u|pvc\s|pn10|pn\s*10|pnio|dn\d{2}|d2721|ong nhua|ba chac|dau noi|keo dan|nhua tien phong|tien phong|ton phong|\bdvt\b|so luong yeu cau|so luong thuc nhan|ten hang hoa)/.test(
      asciiLine
    )
  ) {
    return true;
  }
  return false;
}

function hasHorizontalColumnGap(
  taken: SimpleOcrWord[],
  nextWord: SimpleOcrWord
): boolean {
  if (taken.length === 0) return false;
  const prev = taken[taken.length - 1];
  const wordH = Math.max(8, prev.bbox.y1 - prev.bbox.y0);
  const gap = nextWord.bbox.x0 - prev.bbox.x1;
  if (gap > wordH * 1.55) return true;
  if (taken.length >= 2) {
    let maxInner = 4;
    for (let k = 1; k < taken.length; k++) {
      const g = taken[k].bbox.x0 - taken[k - 1].bbox.x1;
      if (g > maxInner) maxInner = g;
    }
    if (gap > Math.max(22, maxInner * 2.6)) return true;
  }
  return false;
}

function startsNextFieldLabel(
  allWords: SimpleOcrWord[],
  idx: number,
  takenCount: number
): boolean {
  const curRaw = allWords[idx]?.text || '';
  if (curRaw.includes(':')) return true;
  if (takenCount < 2) return false;
  const nextRaw = allWords[idx + 1]?.text || '';
  if (nextRaw.includes(':')) return true;
  if (nextRaw) {
    const pair = `${normalizeTextAscii(stripPunct(curRaw))} ${normalizeTextAscii(stripPunct(nextRaw))}`;
    if (FIELD_LABEL_PAIRS.has(pair)) return true;
  }
  return false;
}

function hasNonPersonContextBefore(words: SimpleOcrWord[], startIdx: number): boolean {
  if (startIdx <= 0) return false;
  const prev1Raw = words[startIdx - 1].text.trim();
  const prev1 = normalizeTextAscii(stripPunct(prev1Raw));

  // House number immediately before a name (e.g. "Số 583 Ngô Gia Tự", "72 Đằng Hải")
  // Allow dash-separated bank account owner (e.g. "904053586 - LE KHANH TUNG")
  if (/^\d+$/.test(stripPunct(prev1Raw)) && !/[-–—]$/.test(prev1Raw)) {
    return true;
  }

  // Single-word non-person prefixes (do NOT block honorific "chị"/"anh"/"ông"/"bà")
  if (
    /^(thon|xom|ap|ban|lang|to|khu|pho|duong|ngo|ngach|hem|xa|phuong|huyen|quan|tinh|tp|tai|ubnd|thi|thanh|noi|nhua|hang|kho|cau|so|cty)$/.test(
      prev1
    )
  ) {
    return true;
  }

  if (startIdx >= 2) {
    const prev2 = normalizeTextAscii(stripPunct(words[startIdx - 2].text));
    const pair = `${prev2} ${prev1}`;
    if (
      /(thanh pho|thi tran|thi xa|toa an|uy ban|vien kiem|chi nhanh|cong ty|ngan hang|giao dich|cua hang|benh vien|truong hoc)/.test(
        pair
      )
    ) {
      return true;
    }
  }
  return false;
}

function stripPunct(w: string): string {
  return w.replace(/^[,.:;()\[\]"'“”‘’«»\-–—|]+|[,.:;()\[\]"'“”‘’«»\-–—|]+$/g, '');
}

function unionWordBoxes(
  words: SimpleOcrWord[],
  imgW: number,
  imgH: number
): NormalizedBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const w of words) {
    if (w.bbox.x0 < x0) x0 = w.bbox.x0;
    if (w.bbox.y0 < y0) y0 = w.bbox.y0;
    if (w.bbox.x1 > x1) x1 = w.bbox.x1;
    if (w.bbox.y1 > y1) y1 = w.bbox.y1;
  }
  return {
    x: clamp01(x0 / Math.max(1, imgW)),
    y: clamp01(y0 / Math.max(1, imgH)),
    w: clamp01((x1 - x0) / Math.max(1, imgW)),
    h: clamp01((y1 - y0) / Math.max(1, imgH)),
  };
}

function isLikelyPersonWord(raw: string): boolean {
  const clean = stripPunct(raw);
  if (!clean || clean.length < 1) return false;
  if (/\d/.test(clean)) return false;
  // Must be letters only (Unicode Latin + Vietnamese diacritics)
  if (!/^[\p{L}]+$/u.test(clean)) return false;
  const first = Array.from(clean)[0];
  return first === first.toUpperCase() && first !== first.toLowerCase();
}

/**
 * Pure heuristic extractor for printed Vietnamese Names, CCCD/CMND numbers, and Phone numbers
 * from Tesseract OCR line/word bounding boxes.
 */
export function extractSensitiveFromOcrLines(
  lines: SimpleOcrLine[],
  imgW: number,
  imgH: number,
  targets: RedactionTargets,
  nameRule: MaskRule,
  idRule: IdMaskRule
): NameRedactionBox[] {
  const results: NameRedactionBox[] = [];
  const usedSignatures = new Set<string>();

  const pushUnique = (item: NameRedactionBox) => {
    const sig = `${item.category}|${Math.round(item.fullBox.x * 50)}|${Math.round(item.fullBox.y * 50)}|${item.fullName}`;
    if (usedSignatures.has(sig)) return;
    usedSignatures.add(sig);
    results.push(item);
  };

  for (const line of lines) {
    const words = line.words || [];
    if (words.length === 0) continue;
    const asciiLine = normalizeTextAscii(line.text || words.map((w) => w.text).join(' '));
    const hasIdKeyword =
      /(cccd|cmnd|can cuoc|chung minh|dinh danh|so the|so giay to|passport)/.test(asciiLine);
    const hasPhoneKeyword = /(sdt|dt|dien thoai|phone|tel|zalo|lien he|di dong)/.test(asciiLine);

    // 1. Detect CCCD / CMND / Phone numbers (including numbers split across 2-4 words)
    const isBankAccountLine =
      /(stk|so tai khoan|tai khoan|vietin|vietcom|techcom|bidv|agribank|mb bank|vib bank|acb|tpbank|vpbank|sacombank)/.test(
        asciiLine
      ) && !hasIdKeyword;
    if ((targets.cccd && !isBankAccountLine) || targets.phone) {
      for (let i = 0; i < words.length; i++) {
        let digitsConcat = '';
        let endIdx = i;
        let validChunk = true;

        for (let j = i; j < Math.min(words.length, i + 4); j++) {
          const raw = words[j].text.trim();
          // Skip date-like tokens (e.g. 27/11/2026) or hyphenated codes with letters
          if (/[\/a-zA-Z]/.test(raw)) {
            if (j === i && raw.startsWith('+84')) {
              // allow +84 prefix
            } else {
              validChunk = false;
              break;
            }
          }
          const onlyDigits = raw.replace(/[^\d+]/g, '');
          if (!onlyDigits) {
            if (j === i) validChunk = false;
            break;
          }
          digitsConcat += onlyDigits.replace(/^\+/, '');
          endIdx = j;

          const matchedWords = words.slice(i, endIdx + 1);
          const cleanText = matchedWords
            .map((w) => w.text.replace(/^[,.:;()]+|[,.:;()]+$/g, ''))
            .join(' ');

          // CCCD 12 digits
          if (targets.cccd && !isBankAccountLine && digitsConcat.length === 12 && /^\d{12}$/.test(digitsConcat)) {
            const fullBox = unionWordBoxes(matchedWords, imgW, imgH);
            pushUnique({
              id: uidRedaction('ocr_cccd'),
              category: 'cccd',
              fullName: cleanText,
              maskedText: computeMaskedText('cccd', cleanText, nameRule, idRule),
              source: 'ocr',
              isHandwritten: false,
              fullBox,
              maskBox: computeMaskBoxForItem('cccd', cleanText, fullBox, nameRule, idRule),
              enabled: true,
            });
            i = endIdx;
            break;
          }

          // Phone 10 digits (03/05/07/08/09) or 11 digits starting 84
          const isVnPhone =
            (/^0[35789]\d{8}$/.test(digitsConcat) ||
              /^84[35789]\d{8}$/.test(digitsConcat));
          if (targets.phone && isVnPhone && (!hasIdKeyword || hasPhoneKeyword)) {
            const fullBox = unionWordBoxes(matchedWords, imgW, imgH);
            pushUnique({
              id: uidRedaction('ocr_phone'),
              category: 'phone',
              fullName: cleanText,
              maskedText: computeMaskedText('phone', cleanText, nameRule, idRule),
              source: 'ocr',
              isHandwritten: false,
              fullBox,
              maskBox: computeMaskBoxForItem('phone', cleanText, fullBox, nameRule, idRule),
              enabled: true,
            });
            i = endIdx;
            break;
          }

          // CMND 9 digits (only when line mentions ID keywords)
          if (
            targets.cccd &&
            hasIdKeyword &&
            digitsConcat.length === 9 &&
            /^\d{9}$/.test(digitsConcat) &&
            !isVnPhone
          ) {
            const fullBox = unionWordBoxes(matchedWords, imgW, imgH);
            pushUnique({
              id: uidRedaction('ocr_cmnd'),
              category: 'cccd',
              fullName: cleanText,
              maskedText: computeMaskedText('cccd', cleanText, nameRule, idRule),
              source: 'ocr',
              isHandwritten: false,
              fullBox,
              maskBox: computeMaskBoxForItem('cccd', cleanText, fullBox, nameRule, idRule),
              enabled: true,
            });
            i = endIdx;
            break;
          }

          if (digitsConcat.length > 12) break;
        }
        if (!validChunk) continue;
      }
    }

    // 2. Detect Vietnamese Personal Names
    const rawLineText = line.text || words.map((w) => w.text).join(' ');
    const skipNamesOnLine =
      isAllCapsHeadingLine(words) ||
      isAddressOrCompanyLine(asciiLine) ||
      isGoodsTableLine(rawLineText, asciiLine);

    if (targets.name && !skipNamesOnLine) {
      let nameFoundOnLabel = false;

      // Strategy A: Name directly after a form label (e.g. "Họ và tên: NGUYỄN VĂN DƯƠNG", "Đại diện: Phạm Văn Thắng   Chức vụ: ...")
      const colonIdx = words.findIndex((w) => w.text.includes(':'));
      if (colonIdx >= 0) {
        const labelPart = normalizeTextAscii(
          words
            .slice(0, colonIdx + 1)
            .map((w) => w.text.replace(/:/g, ''))
            .join(' ')
        );
        const isNameLabel = matchesNameLabel(labelPart);
        if (isNameLabel) {
          const afterWords = words.slice(colonIdx + 1);
          const taken: SimpleOcrWord[] = [];
          for (let k = 0; k < afterWords.length; k++) {
            const w = afterWords[k];
            const clean = stripPunct(w.text);
            if (!clean) continue;
            // Skip leading honorific ("Chị", "Anh", "Ông", "Bà"...)
            if (taken.length === 0 && HONORIFICS.has(normalizeTextAscii(clean))) {
              continue;
            }
            if (hasHorizontalColumnGap(taken, w)) break;
            if (startsNextFieldLabel(afterWords, k, taken.length)) break;
            if (isLikelyPersonWord(clean)) {
              taken.push(w);
              if (/[,.)”"’]$/.test(w.text.trim())) {
                break;
              }
              if (taken.length >= 4) break;
            } else {
              break;
            }
          }
          if (taken.length >= 2) {
            const fullName = taken.map((w) => stripPunct(w.text)).join(' ');
            const normName = normalizeTextAscii(fullName);
            const isOrg = isOrgOrNonNamePhrase(normName);
            if (!isOrg) {
              const fullBox = unionWordBoxes(taken, imgW, imgH);
              let maskBox: NormalizedBox;
              if (nameRule === 'keep_first_letter') {
                maskBox = computeKeepFirstLetterBox(taken[taken.length - 1], imgW, imgH);
              } else if (nameRule === 'hide_given_name') {
                const lastWord = taken[taken.length - 1];
                const lastBox = unionWordBoxes([lastWord], imgW, imgH);
                maskBox = {
                  x: clamp01(lastBox.x - 0.002),
                  y: clamp01(lastBox.y - 0.002),
                  w: clamp01(lastBox.w + 0.006),
                  h: clamp01(Math.min(1, lastBox.h + 0.004)),
                };
              } else {
                maskBox = computeMaskBoxForItem('name', fullName, fullBox, nameRule, idRule);
              }
              pushUnique({
                id: uidRedaction('ocr_name'),
                category: 'name',
                fullName,
                maskedText: computeMaskedText('name', fullName, nameRule, idRule),
                source: 'ocr',
                isHandwritten: false,
                fullBox,
                maskBox,
                enabled: true,
              });
              nameFoundOnLabel = true;
            }
          }
        }
      }

      // Strategy B: Unlabeled sequence starting with a Vietnamese surname
      const isOrgLine =
        /(cong ty|co phan|tnhh|ubnd|uy ban|nhan dan|ngan hang|benh vien|trung tam|chi cuc|cong hoa|xa hoi|chu nghia|doc lap|hanh phuc|bien ban|hop dong|hoa don|noi dung vu an)/.test(
          asciiLine
        );
      if (!nameFoundOnLabel && !isOrgLine) {
        for (let i = 0; i < words.length - 1; i++) {
          const w0 = stripPunct(words[i].text);
          if (!isLikelyPersonWord(w0)) continue;
          if (hasNonPersonContextBefore(words, i)) continue;

          const hasHonorificBefore =
            i > 0 && HONORIFICS.has(normalizeTextAscii(stripPunct(words[i - 1].text)));

          const taken: SimpleOcrWord[] = [words[i]];
          for (let j = i + 1; j < Math.min(words.length, i + 4); j++) {
            const w = words[j];
            if (hasHorizontalColumnGap(taken, w)) break;
            if (startsNextFieldLabel(words, j, taken.length)) break;
            const wj = stripPunct(w.text);
            if (!isLikelyPersonWord(wj)) break;
            taken.push(w);
            if (/[,.)”"’]$/.test(w.text.trim())) break;
          }

          const allCapsPhrase = taken.every((w) => {
            const t = stripPunct(w.text);
            return t === t.toUpperCase() && t !== t.toLowerCase();
          });

          if (!isLikelyVietnameseSurname(w0, allCapsPhrase)) continue;

          // Require 3..4 words when unlabeled without honorific (prevents matching "Ngô Quyền", "Đằng Hải", "Tôn Phong")
          const minWords = hasHonorificBefore ? 2 : 3;
          if (taken.length >= minWords && taken.length <= 4) {
            const fullName = taken.map((w) => stripPunct(w.text)).join(' ');
            const normName = normalizeTextAscii(fullName);
            const isOrg = isOrgOrNonNamePhrase(normName);
            if (isOrg) continue;

            const fullBox = unionWordBoxes(taken, imgW, imgH);
            let maskBox: NormalizedBox;
            if (nameRule === 'keep_first_letter') {
              maskBox = computeKeepFirstLetterBox(taken[taken.length - 1], imgW, imgH);
            } else {
              maskBox = computeMaskBoxForItem('name', fullName, fullBox, nameRule, idRule);
            }

            pushUnique({
              id: uidRedaction('ocr_name'),
              category: 'name',
              fullName,
              maskedText: computeMaskedText('name', fullName, nameRule, idRule),
              source: 'ocr',
              isHandwritten: false,
              fullBox,
              maskBox,
              enabled: true,
            });
            i += taken.length - 1;
          }
        }
      }
    }
  }

  return results;
}

const OCR_MAX_DIM = 2200;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không đọc được ảnh.'));
    img.src = src;
  });
}

/**
 * Runs offline OCR using Tesseract.js (Vietnamese) and locates printed names, CCCD/CMND, and phones.
 */
export async function detectSensitiveOfflineOcr(
  imageDataUrl: string,
  imgW: number,
  imgH: number,
  targets: RedactionTargets,
  nameRule: MaskRule,
  idRule: IdMaskRule,
  onProgress?: (status: string, pct: number) => void
): Promise<NameRedactionBox[]> {
  // ~190 DPI là đủ để định vị chữ; ảnh 3200px chỉ làm OCR chậm hơn
  const image = await loadImage(imageDataUrl);
  const scale = Math.min(1, OCR_MAX_DIM / Math.max(imgW, imgH));
  const ocrW = Math.round(imgW * scale);
  const ocrH = Math.round(imgH * scale);
  const canvas = document.createElement('canvas');
  canvas.width = ocrW;
  canvas.height = ocrH;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, ocrW, ocrH);

  return withOcrWorker('vie', onProgress, async (worker) => {
    const res = await worker.recognize(canvas, {}, { blocks: true, text: true });
    const page = res.data;
    const collectedLines: SimpleOcrLine[] = [];

    if (Array.isArray(page.lines) && page.lines.length > 0) {
      for (const ln of page.lines) {
        collectedLines.push({
          text: ln.text,
          words: (ln.words || []).map((w) => ({ text: w.text, bbox: w.bbox })),
        });
      }
    } else if (Array.isArray(page.blocks)) {
      for (const blk of page.blocks) {
        for (const para of blk.paragraphs || []) {
          for (const ln of para.lines || []) {
            collectedLines.push({
              text: ln.text,
              words: (ln.words || []).map((w) => ({ text: w.text, bbox: w.bbox })),
            });
          }
        }
      }
    }

    return extractSensitiveFromOcrLines(
      collectedLines,
      ocrW,
      ocrH,
      targets,
      nameRule,
      idRule
    );
  });
}

/**
 * Samples the surrounding paper background color around a rectangle so
 * whiteout / dotted masks blend seamlessly into the scanned sheet.
 */
function samplePaperColor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  canvasW: number,
  canvasH: number
): string {
  const pts: [number, number][] = [];
  const syTop = Math.max(0, y - 4);
  const syBot = Math.min(canvasH - 1, y + h + 3);
  for (let i = 0; i <= 4; i++) {
    const sx = Math.max(0, Math.min(canvasW - 1, Math.round(x + (w * i) / 4)));
    pts.push([sx, syTop], [sx, syBot]);
  }
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (const [px, py] of pts) {
    const d = ctx.getImageData(px, py, 1, 1).data;
    // Prefer lighter pixels (paper background rather than adjacent text strokes)
    const lum = 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2];
    if (lum > 140) {
      rs.push(d[0]);
      gs.push(d[1]);
      bs.push(d[2]);
    }
  }
  if (rs.length === 0) return '#FFFFFF';
  const avg = (arr: number[]) =>
    Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
  return `rgb(${avg(rs)}, ${avg(gs)}, ${avg(bs)})`;
}

/**
 * Renders the redacted image onto a canvas (used for both live preview and final export).
 */
export function renderRedactedCanvas(
  baseImage: HTMLImageElement | HTMLCanvasElement,
  redactions: NameRedactionBox[],
  style: MaskStyle
): HTMLCanvasElement {
  const w =
    baseImage instanceof HTMLImageElement
      ? baseImage.naturalWidth || baseImage.width
      : baseImage.width;
  const h =
    baseImage instanceof HTMLImageElement
      ? baseImage.naturalHeight || baseImage.height
      : baseImage.height;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(baseImage, 0, 0, w, h);

  for (const item of redactions) {
    if (!item.enabled) continue;
    const bw = item.maskBox.w * w;
    const bh = item.maskBox.h * h;
    // Nới theo bề dày dòng chữ để không lộ dấu hay đỉnh chữ số khi khung dò lệch 1–2 điểm ảnh
    const pad = Math.max(2, Math.min(bw, bh) * 0.12);
    const padX = bw < bh ? pad : 0;
    const padY = bw < bh ? 0 : pad;
    const rx = Math.round(item.maskBox.x * w - padX);
    const ry = Math.round(item.maskBox.y * h - padY);
    const rw = Math.max(8, Math.round(bw + padX * 2));
    const rh = Math.max(8, Math.round(bh + padY * 2));
    // Vùng che nằm ngoài khung cắt hiện tại
    if (rx >= w || ry >= h || rx + rw <= 0 || ry + rh <= 0) continue;

    if (style === 'blur') {
      const blockSize = Math.max(6, Math.round(rh / 3.2));
      const sx = Math.max(0, Math.min(w - 1, rx));
      const sy = Math.max(0, Math.min(h - 1, ry));
      const sw = Math.min(w - sx, rw);
      const sh = Math.min(h - sy, rh);
      if (sw <= 0 || sh <= 0) continue;
      const smallW = Math.max(2, Math.round(sw / blockSize));
      const smallH = Math.max(2, Math.round(sh / blockSize));
      const tmp = document.createElement('canvas');
      tmp.width = smallW;
      tmp.height = smallH;
      tmp.getContext('2d')!.drawImage(canvas, sx, sy, sw, sh, 0, 0, smallW, smallH);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, smallW, smallH, sx, sy, sw, sh);
      ctx.restore();
      continue;
    }

    if (style === 'blackout') {
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(rx, ry, rw, rh);
      continue;
    }

    const paperBg = samplePaperColor(ctx, rx, ry, rw, rh, w, h);
    ctx.fillStyle = paperBg;
    ctx.fillRect(rx, ry, rw, rh);

    // Trang xoay ngang: vùng che cao và hẹp, chỉ cần tẩy trắng
    if (style === 'dots_white' && rw >= rh * 0.6) {
      const dotCount = Math.max(4, Math.min(14, Math.round(rw / Math.max(8, (rh - padY * 2) * 0.42))));
      const dots = '.'.repeat(dotCount);
      const fontSize = Math.max(12, Math.round((rh - padY * 2) * 0.92));
      ctx.save();
      ctx.fillStyle = '#1E293B';
      ctx.font = `700 ${fontSize}px sans-serif`;
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';
      const baselineY = ry + padY + (rh - padY * 2) * 0.82;
      ctx.fillText(dots, rx + 2, baselineY, Math.max(8, rw - 4));
      ctx.restore();
    }
  }

  return canvas;
}

/**
 * One-step automatic detection & redaction helper.
 * Prefers Gemini Vision AI when a Gemini API key is configured; falls back cleanly to Offline OCR.
 */
export async function autoRedactImageDataUrl(
  imageDataUrl: string,
  imgW: number,
  imgH: number,
  options?: {
    targets?: RedactionTargets;
    nameRule?: MaskRule;
    idRule?: IdMaskRule;
    style?: MaskStyle;
    onProgress?: (status: string, pct: number) => void;
  }
): Promise<{
  processedDataUrl: string;
  unredactedDataUrl: string;
  redactions: NameRedactionBox[];
  redactionStyle: MaskStyle;
  redactionRule: MaskRule;
  idMaskRule: IdMaskRule;
}> {
  const targets = options?.targets ?? { name: true, cccd: true, phone: true };
  const nameRule = options?.nameRule ?? 'keep_first_letter';
  const idRule = options?.idRule ?? 'hide_all';
  const style = options?.style ?? 'dots_white';

  let found: NameRedactionBox[] = [];
  const apiKey = getGeminiApiKey();

  if (apiKey) {
    try {
      options?.onProgress?.('Đang dùng AI quét Họ tên & CCCD (viết tay + in)...', 40);
      found = await detectSensitiveWithGemini(
        imageDataUrl,
        apiKey,
        targets,
        nameRule,
        idRule
      );
    } catch {
      options?.onProgress?.('AI tạm gián đoạn, chuyển sang quét Offline...', 20);
      found = await detectSensitiveOfflineOcr(
        imageDataUrl,
        imgW,
        imgH,
        targets,
        nameRule,
        idRule,
        options?.onProgress
      );
    }
  } else {
    found = await detectSensitiveOfflineOcr(
      imageDataUrl,
      imgW,
      imgH,
      targets,
      nameRule,
      idRule,
      options?.onProgress
    );
  }

  if (found.length === 0) {
    return {
      processedDataUrl: imageDataUrl,
      unredactedDataUrl: imageDataUrl,
      redactions: [],
      redactionStyle: style,
      redactionRule: nameRule,
      idMaskRule: idRule,
    };
  }

  const baseImg = await loadImage(imageDataUrl);

  const redactedCanvas = renderRedactedCanvas(baseImg, found, style);
  return {
    processedDataUrl: redactedCanvas.toDataURL('image/jpeg', 0.92),
    unredactedDataUrl: imageDataUrl,
    redactions: found,
    redactionStyle: style,
    redactionRule: nameRule,
    idMaskRule: idRule,
  };
}
