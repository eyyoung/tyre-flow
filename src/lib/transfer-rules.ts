/**
 * 转移台账生成规则中前后端共用的常量（不依赖数据库，可在页面中引用）
 */

/** 每车卸车净重下限（kg）：转移车每趟至少拉 30 吨 */
export const MIN_TRIP_UNLOADING_KG = 30000;

/** 手填折损合计的上限：不超过卸车净重合计的 3%（防止吨、公斤之类的误填） */
export const MAX_MANUAL_LOSS_RATIO = 0.03;
