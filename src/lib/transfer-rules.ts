/**
 * 转移台账生成规则中前后端共用的常量（不依赖数据库，可在页面中引用）
 */

/** 每车卸车净重下限（kg）：转移车每趟至少拉 30 吨 */
export const MIN_TRIP_UNLOADING_KG = 30000;

/** 生成的卸车净重合计在目标值上下浮动的比例：±3% */
export const UNLOADING_TOTAL_TOLERANCE = 0.03;

/** 卸车净重合计允许的范围（kg，按 10kg 磅秤精度向内取整） */
export function getUnloadingTotalRange(targetKg: number): { min: number; max: number } {
  // 减去/加上一个极小量，避免 1000000 × 0.97 这类浮点误差把整 10kg 取整到下一档
  return {
    min: Math.ceil((targetKg * (1 - UNLOADING_TOTAL_TOLERANCE)) / 10 - 1e-6) * 10,
    max: Math.floor((targetKg * (1 + UNLOADING_TOTAL_TOLERANCE)) / 10 + 1e-6) * 10,
  };
}

/** 手填折损合计的上限：不超过卸车净重合计的 3%（防止吨、公斤之类的误填） */
export const MAX_MANUAL_LOSS_RATIO = 0.03;
