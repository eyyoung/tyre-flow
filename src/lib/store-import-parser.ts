/**
 * 门店导入文件解析与表头识别（服务端专用）
 *
 * 支持：
 * - .xlsx（exceljs，按 ZIP 魔数或扩展名识别）
 * - .xls（xlsx，按 OLE2 魔数或扩展名识别，兼容 BIFF8 / XML / HTML 表格）
 * - .csv（自动识别 UTF-8 / GB18030 编码，RFC-4180 状态机支持引号内逗号与换行）
 */

import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { cleanCompanyName } from './store-import-constants';

export interface ParsedTabularFile {
  fileName: string;
  detectedFormat: 'xlsx' | 'xls' | 'csv';
  encoding?: 'utf-8' | 'gb18030';
  rows: string[][];
}

export interface ParsedStoreCandidate {
  sourceFile: string;
  sourceRow: number;
  name: string;
  businessStatus: string;
  category: string;
  legalPerson: string | null;
  contactPhone: string | null;
  businessLicense: string | null;
  address: string;
  province: string | null;
  city: string | null;
  district: string | null;
  longitude: number | null;
  latitude: number | null;
  estimatedTravelMinutes: number | null;
}

const PLACEHOLDER_VALUES = new Set([
  '-',
  '—',
  '–',
  '--',
  '无',
  '暂无',
  '/',
  'n/a',
  'na',
  'null',
  'undefined',
]);

/** 常见表头别名映射（同时兼容企查查、爱企查、stores.csv） */
const FIELD_ALIASES = {
  name: ['企业名称', '公司名称', '门店名称', '名称'],
  businessStatus: ['登记状态', '经营状态', '企业状态', '存续状态'],
  category: ['来源分类', '所属行业', '国标行业'],
  legalPerson: ['法定代表人', '法人代表', '法人', '经营者', '负责人'],
  phone: ['电话', '联系电话', '手机', '手机号'],
  morePhone: ['更多电话', '其他电话', '备用电话'],
  businessLicense: ['统一社会信用代码', '营业执照号', '注册号'],
  address: ['企业地址', '注册地址', '详细地址', '地址', '经营场所'],
  province: ['所属省份', '省份', '省'],
  city: ['所属城市', '城市', '市'],
  district: ['所属区县', '区县', '所属区/县', '县/区'],
  longitude: ['经度', 'lng', 'longitude'],
  latitude: ['纬度', 'lat', 'latitude'],
  estimatedTravelMinutes: ['预估行程', '预估行程(分钟)', '预估行程（分钟）'],
} as const;

type FieldKey = keyof typeof FIELD_ALIASES;

/** 构建归一化列名 -> 字段键 的反查表 */
function normalizeHeader(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase();
}

const HEADER_LOOKUP = new Map<string, FieldKey>();
for (const [field, aliases] of Object.entries(FIELD_ALIASES) as Array<
  [FieldKey, readonly string[]]
>) {
  for (const alias of aliases) {
    HEADER_LOOKUP.set(normalizeHeader(alias), field);
  }
}

const NAME_HEADER_SET = new Set(
  FIELD_ALIASES.name.slice(0, 3).map((h) => normalizeHeader(h))
);

/** 自动检测 UTF-8 / GB18030 并解码 CSV Buffer */
export function decodeTextBuffer(buffer: Buffer): {
  text: string;
  encoding: 'utf-8' | 'gb18030';
} {
  let slice = buffer;
  // 去除 UTF-8 BOM
  if (
    slice.length >= 3 &&
    slice[0] === 0xef &&
    slice[1] === 0xbb &&
    slice[2] === 0xbf
  ) {
    slice = slice.subarray(3);
  }

  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return { text: decoder.decode(slice), encoding: 'utf-8' };
  } catch {
    const decoder = new TextDecoder('gb18030');
    return { text: decoder.decode(slice), encoding: 'gb18030' };
  }
}

/** RFC-4180 CSV 状态机解析（支持引号转义 ""、引号内逗号、引号内换行） */
export function parseCSVText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (next === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  // 收尾最后一行
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

/** 将 ExcelJS 单元格值安全转为字符串 */
function excelCellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text || '').join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    if ('result' in value && value.result !== undefined && value.result !== null) {
      return excelCellToString(value.result as ExcelJS.CellValue);
    }
    if ('error' in value) {
      return '';
    }
  }
  return String(value);
}

function isZipBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

function isOle2Buffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0
  );
}

async function parseXlsxBuffer(buffer: Buffer): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  const arrayBuffer = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  ) as ArrayBuffer;
  await workbook.xlsx.load(arrayBuffer);

  const worksheet = workbook.worksheets.find((ws) => ws.rowCount > 0);
  if (!worksheet) return [];

  const rows: string[][] = [];
  let maxCols = 0;
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    if (row.cellCount > maxCols) maxCols = row.cellCount;
  });

  worksheet.eachRow({ includeEmpty: false }, (row) => {
    const values: string[] = [];
    for (let c = 1; c <= maxCols; c++) {
      values.push(excelCellToString(row.getCell(c).value));
    }
    rows.push(values);
  });

  return rows;
}

function parseXlsBuffer(buffer: Buffer): string[][] {
  const workbook = XLSX.read(buffer, { type: 'buffer', raw: false });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return [];
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
    raw: false,
  });
  return rawRows.map((r) => (Array.isArray(r) ? r.map((v) => String(v ?? '')) : []));
}

/** 统一解析上传的 .xlsx / .xls / .csv 文件为二维字符串数组 */
export async function parseTabularFile(
  fileName: string,
  buffer: Buffer
): Promise<ParsedTabularFile> {
  const lowerName = fileName.toLowerCase();

  if (isZipBuffer(buffer) || lowerName.endsWith('.xlsx')) {
    const rows = await parseXlsxBuffer(buffer);
    return { fileName, detectedFormat: 'xlsx', rows };
  }

  if (isOle2Buffer(buffer) || lowerName.endsWith('.xls')) {
    const rows = parseXlsBuffer(buffer);
    return { fileName, detectedFormat: 'xls', rows };
  }

  const { text, encoding } = decodeTextBuffer(buffer);
  const rows = parseCSVText(text);
  return { fileName, detectedFormat: 'csv', encoding, rows };
}

/** 脏值归一化：将 "-" / "—" / "无" / "N/A" 等占位符转为空字符串 */
export function normalizeCellValue(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  if (PLACEHOLDER_VALUES.has(trimmed.toLowerCase())) return '';
  return trimmed;
}

/** 合并电话与更多电话并去重 */
export function mergePhones(phone: string, morePhone: string): string | null {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const source of [phone, morePhone]) {
    if (!source) continue;
    for (const token of source.split(/[,，;；、\s]+/)) {
      const cleaned = normalizeCellValue(token);
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        result.push(cleaned);
      }
    }
  }
  return result.length > 0 ? result.join(',') : null;
}

/** 解析坐标值，无效或 0 返回 null */
export function parseCoordinate(
  value: string | number | null | undefined
): number | null {
  if (value === null || value === undefined || value === '') return null;
  const cleaned = typeof value === 'string' ? normalizeCellValue(value) : value;
  if (cleaned === '') return null;
  const num = typeof cleaned === 'number' ? cleaned : parseFloat(cleaned);
  if (!Number.isFinite(num) || num === 0) return null;
  return num;
}

/** 解析预估行程时间（分钟） */
export function parseEstimatedTime(
  value: string | number | null | undefined
): number | null {
  if (value === null || value === undefined || value === '') return null;
  const cleaned = typeof value === 'string' ? normalizeCellValue(value) : value;
  if (cleaned === '') return null;
  const num = typeof cleaned === 'number' ? Math.round(cleaned) : parseInt(cleaned, 10);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

/** 清理地址中的重复省市区字段（仅在最终入库前调用，避免破坏城市一致性检查与预览展示） */
export function cleanupAddressFields<
  T extends {
    address: string;
    province: string | null;
    city: string | null;
    district: string | null;
  }
>(store: T): T {
  const { address, province, city, district } = store;
  if (!address) return store;

  const hasProvince = province && address.includes(province);
  const hasCity = city && address.includes(city);
  const hasDistrict = district && address.includes(district);

  if (hasProvince || hasCity || hasDistrict) {
    return {
      ...store,
      province: hasProvince ? null : province,
      city: hasCity ? null : city,
      district: hasDistrict ? null : district,
    };
  }
  return store;
}

/** 从二维字符串行中自动查找表头并映射为候选门店列表 */
export function extractStoreCandidates(parsed: ParsedTabularFile): {
  candidates: ParsedStoreCandidate[];
  rawDataRowCount: number;
  headerRowNumber: number;
  matchedFields: string[];
} {
  const { rows, fileName } = parsed;

  let headerIdx = -1;
  let checkedNonEmpty = 0;

  for (let i = 0; i < rows.length && checkedNonEmpty < 20; i++) {
    const row = rows[i];
    const hasContent = row.some((c) => normalizeCellValue(c) !== '');
    if (!hasContent) continue;
    checkedNonEmpty++;

    const normalizedCells = row.map((c) => normalizeHeader(c));
    if (normalizedCells.some((c) => NAME_HEADER_SET.has(c))) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1) {
    throw new Error(
      `文件「${fileName}」未找到包含【企业名称 / 公司名称 / 门店名称】的表头行`
    );
  }

  const headerRow = rows[headerIdx];
  const fieldIndexMap: Partial<Record<FieldKey, number>> = {};

  headerRow.forEach((cell, idx) => {
    const normalized = normalizeHeader(cell);
    const field = HEADER_LOOKUP.get(normalized);
    if (field && fieldIndexMap[field] === undefined) {
      fieldIndexMap[field] = idx;
    }
  });

  if (fieldIndexMap.name === undefined) {
    throw new Error(`文件「${fileName}」表头缺少名称列`);
  }

  const getField = (row: string[], key: FieldKey): string => {
    const idx = fieldIndexMap[key];
    if (idx === undefined) return '';
    return normalizeCellValue(row[idx]);
  };

  const candidates: ParsedStoreCandidate[] = [];
  let rawDataRowCount = 0;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.every((c) => normalizeCellValue(c) === '')) continue;
    rawDataRowCount++;

    const rawName = getField(row, 'name');
    const name = cleanCompanyName(rawName);
    const businessStatus = getField(row, 'businessStatus');
    const category = getField(row, 'category');
    const legalPerson = getField(row, 'legalPerson') || null;
    const phone = getField(row, 'phone');
    const morePhone = getField(row, 'morePhone');
    const contactPhone = mergePhones(phone, morePhone);
    const businessLicense = getField(row, 'businessLicense') || null;
    const address = getField(row, 'address');
    const province = getField(row, 'province') || null;
    const city = getField(row, 'city') || null;
    const district = getField(row, 'district') || null;
    const longitude = parseCoordinate(getField(row, 'longitude'));
    const latitude = parseCoordinate(getField(row, 'latitude'));
    const estimatedTravelMinutes = parseEstimatedTime(
      getField(row, 'estimatedTravelMinutes')
    );

    candidates.push({
      sourceFile: fileName,
      sourceRow: i + 1,
      name,
      businessStatus,
      category,
      legalPerson,
      contactPhone,
      businessLicense,
      address,
      province,
      city,
      district,
      longitude,
      latitude,
      estimatedTravelMinutes,
    });
  }

  return {
    candidates,
    rawDataRowCount,
    headerRowNumber: headerIdx + 1,
    matchedFields: Object.keys(fieldIndexMap),
  };
}
