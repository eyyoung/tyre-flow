/**
 * 坐标合理性校验
 *
 * 业务只在中国境内，收集点或门店坐标落在中国范围之外（例如占位值 1,1）
 * 说明数据有问题，不能拿去做路径规划，否则会得到错误的行程或大量失败。
 */

/** 中国经纬度粗略范围（含南海诸岛），用于识别明显错误的坐标 */
export const CHINA_BOUNDS = {
  minLng: 73,
  maxLng: 136,
  minLat: 3,
  maxLat: 54,
} as const;

/** 坐标是否存在、为有限数且不为 0 */
export function hasCoords(
  lng: number | null | undefined,
  lat: number | null | undefined
): boolean {
  return (
    typeof lng === "number" &&
    typeof lat === "number" &&
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng !== 0 &&
    lat !== 0
  );
}

/** 坐标是否落在中国范围内 */
export function isWithinChina(lng: number, lat: number): boolean {
  return (
    lng >= CHINA_BOUNDS.minLng &&
    lng <= CHINA_BOUNDS.maxLng &&
    lat >= CHINA_BOUNDS.minLat &&
    lat <= CHINA_BOUNDS.maxLat
  );
}

/** 坐标存在、非 0 且在中国范围内 */
export function isPlausibleCoords(
  lng: number | null | undefined,
  lat: number | null | undefined
): boolean {
  return hasCoords(lng, lat) && isWithinChina(lng as number, lat as number);
}

export function formatCoords(
  lng: number | null | undefined,
  lat: number | null | undefined
): string {
  return `(${lng ?? "null"}, ${lat ?? "null"})`;
}
