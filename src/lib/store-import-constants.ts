/**
 * 门店导入清洗规则常量与纯函数（前后端共用，不引入 prisma）
 */

export const STORE_IMPORT_CONFIG_KEYS = {
  MIN_NAME_LENGTH: 'store_import_min_name_length',
  WHITELIST_KEYWORDS: 'store_import_whitelist_keywords',
  BLACKLIST_KEYWORDS: 'store_import_blacklist_keywords',
} as const;

export const DEFAULT_STORE_IMPORT_MIN_NAME_LENGTH = 6;

export const DEFAULT_STORE_IMPORT_WHITELIST_KEYWORDS = [
  '轮胎',
  '补胎',
  '汽车',
  '汽修',
  '汽车修理',
  '汽车服务',
  '汽车配件',
  '汽配',
  '汽贸',
  '车胎',
  '换胎',
  '修车',
  '洗车',
  '胎',
] as const;

export const DEFAULT_STORE_IMPORT_BLACKLIST_KEYWORDS = [
  '汽车租赁',
  '汽车金融',
  '汽车保险',
  '车行',
] as const;

export const INACTIVE_BUSINESS_STATUS_KEYWORDS = [
  '注销',
  '吊销',
  '停业',
  '歇业',
  '迁出',
  '清算',
  '撤销',
] as const;

/** 按中英文逗号、分号、顿号、换行切分关键词，trim、去空、去重 */
export function parseKeywordList(raw: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[,，;；、\r\n]+/)) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

/** 清理企业名称：移除中英文括号及括号内内容 */
export function cleanCompanyName(name: string): string {
  if (!name) return '';
  return name
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .trim();
}

/** 判断登记/经营状态是否为非在业（子串匹配，兼容"吊销，未注销"等复合状态） */
export function isInactiveBusinessStatus(status: string | null | undefined): boolean {
  if (!status) return false;
  const trimmed = status.trim();
  if (!trimmed) return false;
  return INACTIVE_BUSINESS_STATUS_KEYWORDS.some((kw) => trimmed.includes(kw));
}

/** 检查企业名称是否命中轮胎相关白名单且未命中黑名单（白名单为空时不拦截） */
export function isTireRelatedName(
  name: string,
  whitelist: readonly string[],
  blacklist: readonly string[]
): boolean {
  if (!name) return false;
  if (blacklist.some((kw) => kw && name.includes(kw))) {
    return false;
  }
  if (whitelist.length === 0) {
    return true;
  }
  return whitelist.some((kw) => kw && name.includes(kw));
}
