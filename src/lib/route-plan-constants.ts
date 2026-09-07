/**
 * 路径规划相关常量（前后端共用，不引入 prisma）
 */

/** 系统配置里的调度器运行开关键名（true/false，缺省为开） */
export const ROUTE_PLAN_SCHEDULER_CONFIG_KEY = 'route_plan_scheduler_enabled';

/** 单个门店"无可行路线"累计失败达到该次数后，调度器不再自动重试，需重新地理编码或人工处理 */
export const MAX_ROUTE_PLAN_FAILURES = 3;

/** 门店是否因失败次数达到上限而被调度器搁置 */
export function isRoutePlanExhausted(store: { routePlanFailCount?: number | null }): boolean {
  return (store.routePlanFailCount ?? 0) >= MAX_ROUTE_PLAN_FAILURES;
}
