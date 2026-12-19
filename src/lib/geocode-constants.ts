/**
 * 地理编码相关常量（前后端共用，不引入 prisma）
 */

/** 单个门店"地址无结果/坐标出界"累计失败达到该次数后，后台任务不再自动重试，需修改地址或人工处理 */
export const MAX_GEOCODE_FAILURES = 3;

/** 门店是否因地理编码失败次数达到上限而被搁置 */
export function isGeocodeExhausted(store: { geocodeFailCount?: number | null }): boolean {
  return (store.geocodeFailCount ?? 0) >= MAX_GEOCODE_FAILURES;
}
