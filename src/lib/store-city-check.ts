/**
 * 门店导入的城市一致性校验（前后端共用）
 *
 * 目的：防止把 A 市的门店整批导入到 B 市的收集点。
 * 规则：一条记录只要其「所属城市」或「注册地址」提到了收集点所在城市，就视为一致；
 * 否则计为不一致。不一致比例超过 CITY_MISMATCH_BLOCK_RATIO 时，服务端拒绝导入，
 * 除非请求显式带上 forceCityMismatch。
 */

/** 不一致比例达到该阈值时视为"大概率选错收集点"，需要显式确认 */
export const CITY_MISMATCH_BLOCK_RATIO = 0.5;

export interface CityCheckRow {
  city?: string | null;
  address?: string | null;
}

export interface CityCheckResult {
  /** 收集点城市为空时为 false，此时无法校验 */
  checked: boolean;
  /** 归一化后的收集点城市名（去掉"市"等后缀） */
  cityCore: string;
  total: number;
  mismatch: number;
  /** mismatch / total，total 为 0 时为 0 */
  ratio: number;
  /** 是否达到拦截阈值 */
  blocked: boolean;
}

/** 去掉城市名末尾的行政区划后缀，便于做包含匹配：合肥市 -> 合肥，马鞍山 -> 马鞍山 */
export function normalizeCityName(city: string | null | undefined): string {
  const trimmed = (city || "").trim();
  if (!trimmed) return "";
  const suffixes = ["自治州", "地区", "盟", "市"];
  for (const suffix of suffixes) {
    if (trimmed.length > suffix.length + 1 && trimmed.endsWith(suffix)) {
      return trimmed.slice(0, -suffix.length);
    }
  }
  return trimmed;
}

/** 记录的城市或地址是否提到了收集点城市 */
export function rowMentionsCity(row: CityCheckRow, cityCore: string): boolean {
  if (!cityCore) return true;
  const city = row.city || "";
  const address = row.address || "";
  return city.includes(cityCore) || address.includes(cityCore);
}

export function checkCityConsistency(
  rows: CityCheckRow[],
  collectionPointCity: string | null | undefined
): CityCheckResult {
  const cityCore = normalizeCityName(collectionPointCity);
  const total = rows.length;
  if (!cityCore) {
    return { checked: false, cityCore, total, mismatch: 0, ratio: 0, blocked: false };
  }
  const mismatch = rows.filter((row) => !rowMentionsCity(row, cityCore)).length;
  const ratio = total > 0 ? mismatch / total : 0;
  return {
    checked: true,
    cityCore,
    total,
    mismatch,
    ratio,
    blocked: total > 0 && ratio >= CITY_MISMATCH_BLOCK_RATIO,
  };
}
