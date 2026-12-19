/**
 * 路径规划定时任务调度器
 * 每 1 分钟检测一次，如果有待处理门店且没有任务在运行，则启动处理任务
 *
 * 开关：
 * - 环境变量 ROUTE_PLAN_SCHEDULER_ENABLED=false：本进程完全不启动调度器
 * - 系统配置 route_plan_scheduler_enabled=false：每次检测和每个批次前都会读取，
 *   关闭后正在运行的任务会在当前批次结束时停止。做门店迁移、修正收集点坐标前先关掉。
 *
 * 失败处理：
 * - 任何情况下都不再改动门店坐标
 * - 只有"无可行路线"(NO_ROUTE) 计入门店的 routePlanFailCount，达到 MAX_ROUTE_PLAN_FAILURES 后不再自动重试；
 *   重新地理编码会把计数清零
 * - 接口/网络错误不计数，下一轮自动重试；连续 MAX_CONSECUTIVE_API_ERRORS 次则中止本轮
 * - 收集点坐标必须落在中国范围内，否则该收集点下的门店本轮全部跳过并记日志
 * - 收集点坐标按批次重新读取，不跨批次缓存
 */

import { buildDeduplicatedFullAddress } from './address-utils';
import prisma from './db';
import {
  getLocationService,
  getQPSDelay,
  getLBSProviderType,
  type LocationServiceProvider,
} from './location-service';
import { hasCoords, isWithinChina, formatCoords } from './geo-bounds';
import {
  ROUTE_PLAN_SCHEDULER_CONFIG_KEY,
  MAX_ROUTE_PLAN_FAILURES,
} from './route-plan-constants';

export { ROUTE_PLAN_SCHEDULER_CONFIG_KEY, MAX_ROUTE_PLAN_FAILURES };
/** 一轮任务中连续出现接口/网络错误达到该次数时中止本轮 */
const MAX_CONSECUTIVE_API_ERRORS = 5;
const BATCH_SIZE = 50;
const CHECK_INTERVAL_MS = 60_000;
const LOG = '[RoutePlanScheduler]';

// 任务运行标记
let isTaskRunning = false;
// 上一次读到的配置开关状态，只在状态变化时打日志
let lastConfigEnabled: boolean | null = null;

function parseEnabled(value: string | null | undefined, defaultValue: boolean): boolean {
  if (value === null || value === undefined) return defaultValue;
  const v = value.trim().toLowerCase();
  if (v === '') return defaultValue;
  return !['false', '0', 'off', 'no'].includes(v);
}

/** 启动开关：环境变量 ROUTE_PLAN_SCHEDULER_ENABLED */
export function isSchedulerEnabledByEnv(): boolean {
  return parseEnabled(process.env.ROUTE_PLAN_SCHEDULER_ENABLED, true);
}

/** 运行开关：系统配置 route_plan_scheduler_enabled，读不到配置时视为关闭 */
export async function isSchedulerEnabledByConfig(): Promise<boolean> {
  try {
    const config = await prisma.systemConfig.findUnique({
      where: { key: ROUTE_PLAN_SCHEDULER_CONFIG_KEY },
    });
    const enabled = parseEnabled(config?.value, true);
    if (lastConfigEnabled !== enabled) {
      console.log(`${LOG} Scheduler ${enabled ? 'enabled' : 'disabled'} by system config`);
      lastConfigEnabled = enabled;
    }
    return enabled;
  } catch (error) {
    console.error(`${LOG} Failed to read config, treating scheduler as disabled:`, error);
    return false;
  }
}

/** 检查当前是否存在运行中的后台地理编码任务（两者共用 LBS Key，需让出 QPS） */
export async function hasActiveGeocodeJob(): Promise<boolean> {
  try {
    const count = await prisma.backgroundJob.count({
      where: {
        type: 'STORE_GEOCODE',
        status: 'PROCESSING',
      },
    });
    return count > 0;
  } catch (error) {
    console.error(`${LOG} Failed to check active geocode job:`, error);
    return false;
  }
}

/** 待自动规划门店的查询条件（与状态接口共用） */
export function pendingStoreWhere() {
  return {
    isVirtual: false,
    status: 'ACTIVE' as const,
    longitude: { not: null, notIn: [0] },
    latitude: { not: null, notIn: [0] },
    estimatedTravelMinutes: 0,
    routePlanFailCount: { lt: MAX_ROUTE_PLAN_FAILURES },
  };
}

/** 因失败次数达到上限而被搁置、需要人工处理的门店条件 */
export function exhaustedStoreWhere() {
  return {
    isVirtual: false,
    status: 'ACTIVE' as const,
    estimatedTravelMinutes: 0,
    routePlanFailCount: { gte: MAX_ROUTE_PLAN_FAILURES },
  };
}

type Coords = { longitude: number; latitude: number };
type PendingStore = {
  id: string;
  code: string;
  longitude: number | null;
  latitude: number | null;
  collectionPointId: string;
};
type CpCoordsResult =
  | { coords: Coords; geocoded?: boolean; reason?: undefined }
  | { coords: null; geocoded?: boolean; reason: string };

const ROUTE_PLAN_RETRY_DELAYS_MS = [1500, 3000] as const;

// 获取收集点坐标：已有坐标则校验范围；没有则按地址地理编码并写回
async function getCollectionPointCoords(
  collectionPointId: string,
  locationService: LocationServiceProvider
): Promise<CpCoordsResult> {
  const cp = await prisma.collectionPoint.findUnique({
    where: { id: collectionPointId },
  });

  if (!cp) return { coords: null, reason: `收集点 ${collectionPointId} 不存在` };

  if (hasCoords(cp.longitude, cp.latitude)) {
    const coords = { longitude: cp.longitude as number, latitude: cp.latitude as number };
    if (!isWithinChina(coords.longitude, coords.latitude)) {
      return {
        coords: null,
        reason: `收集点 ${cp.code} 坐标 ${formatCoords(coords.longitude, coords.latitude)} 不在中国范围内，请先在收集点管理中修正`,
      };
    }
    return { coords };
  }

  // 需要先对收集点进行地理编码
  const fullAddress = buildDeduplicatedFullAddress(cp);

  try {
    const geocodeResult = await locationService.geocode(fullAddress);

    if (geocodeResult.success && geocodeResult.longitude && geocodeResult.latitude) {
      const { longitude, latitude } = geocodeResult;
      if (!isWithinChina(longitude, latitude)) {
        return {
          coords: null,
          reason: `收集点 ${cp.code} 地理编码结果 ${formatCoords(longitude, latitude)} 不在中国范围内，未写入，请人工设置坐标`,
        };
      }

      await prisma.collectionPoint.update({
        where: { id: collectionPointId },
        data: { longitude, latitude },
      });
      console.log(`${LOG} Collection point ${cp.code} geocoded to ${formatCoords(longitude, latitude)}`);
      return { coords: { longitude, latitude }, geocoded: true };
    }

    return {
      coords: null,
      geocoded: true,
      reason: `收集点 ${cp.code} 地理编码失败: ${geocodeResult.error || '未知错误'}`,
    };
  } catch (error) {
    return {
      coords: null,
      geocoded: true,
      reason: `收集点 ${cp.code} 地理编码异常: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

// 记录一次"无可行路线"类失败，返回累计次数；不改动坐标
async function recordStoreFailure(storeId: string, error: string): Promise<number> {
  const updated = await prisma.store.update({
    where: { id: storeId },
    data: { routePlanFailCount: { increment: 1 }, routePlanLastError: error },
    select: { routePlanFailCount: true },
  });
  return updated.routePlanFailCount;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// 执行完整的路径规划任务（处理所有待规划门店，每个门店本轮最多处理一次）
async function runFullRoutePlanTask() {
  isTaskRunning = true;
  const providerType = getLBSProviderType();
  console.log(`${LOG} Task started (provider: ${providerType})`);

  let totalProcessed = 0;
  let totalSuccess = 0;
  let totalFailed = 0;
  let totalSkipped = 0;
  let stopReason: string | null = null;

  try {
    const locationService = await getLocationService();
    if (!locationService) {
      console.log(`${LOG} No API key configured, task skipped`);
      return;
    }

    const qpsDelay = getQPSDelay();
    // 本轮内坐标有问题的收集点：后续批次直接排除，避免反复查询和刷日志
    const skippedCpIds = new Set<string>();
    let consecutiveApiErrors = 0;
    let cursorId: string | null = null;

    while (true) {
      // 每个批次前重新检查开关，关闭后在批次边界停止
      if (!(await isSchedulerEnabledByConfig())) {
        stopReason = '调度器已被系统配置关闭';
        break;
      }

      // 后台地理编码活跃时让出共享 LBS 配额，下一分钟自动衔接
      if (await hasActiveGeocodeJob()) {
        stopReason = '后台地理编码任务运行中，本轮暂停让出 LBS 配额';
        break;
      }

      const batch: PendingStore[] = await prisma.store.findMany({
        where: {
          ...pendingStoreWhere(),
          ...(skippedCpIds.size > 0
            ? { collectionPointId: { notIn: [...skippedCpIds] } }
            : {}),
        },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        select: {
          id: true,
          code: true,
          longitude: true,
          latitude: true,
          collectionPointId: true,
        },
      });

      if (batch.length === 0) break;
      cursorId = batch[batch.length - 1].id;
      console.log(`${LOG} Processing batch of ${batch.length} stores...`);

      // 收集点坐标每个批次重新读取（不跨批次缓存），中途修正坐标后下一批即可生效
      const cpCoords = new Map<string, CpCoordsResult>();

      for (const store of batch) {
        const cpId = store.collectionPointId;
        if (skippedCpIds.has(cpId)) {
          totalSkipped++;
          continue;
        }

        let cpResult = cpCoords.get(cpId);
        if (!cpResult) {
          cpResult = await getCollectionPointCoords(cpId, locationService);
          cpCoords.set(cpId, cpResult);
          if (cpResult.geocoded) {
            await sleep(qpsDelay);
          }
        }

        if (!cpResult.coords) {
          console.error(`${LOG} ✗ ${cpResult.reason}；该收集点下的待规划门店本轮全部跳过`);
          skippedCpIds.add(cpId);
          totalSkipped++;
          continue;
        }

        const storeLng = store.longitude as number;
        const storeLat = store.latitude as number;

        // 门店坐标明显异常时不调用接口，直接记失败
        if (!isWithinChina(storeLng, storeLat)) {
          const error = `门店坐标 ${formatCoords(storeLng, storeLat)} 不在中国范围内`;
          const failCount = await recordStoreFailure(store.id, error);
          totalFailed++;
          console.log(`${LOG} ✗ Store ${store.code}: ${error} (fail ${failCount}/${MAX_ROUTE_PLAN_FAILURES})`);
          continue;
        }

        let result = await locationService.planRoute(
          storeLng,
          storeLat,
          cpResult.coords.longitude,
          cpResult.coords.latitude
        );
        for (let attempt = 0; attempt < ROUTE_PLAN_RETRY_DELAYS_MS.length; attempt++) {
          if (
            result.success ||
            (result.errorType !== 'RATE_LIMIT' && result.errorType !== 'NETWORK')
          ) {
            break;
          }
          const waitMs = ROUTE_PLAN_RETRY_DELAYS_MS[attempt];
          console.warn(
            `${LOG} Store ${store.code} transient error (${result.errorType}), retry ${attempt + 1}/${ROUTE_PLAN_RETRY_DELAYS_MS.length} after ${waitMs}ms: ${result.error}`
          );
          await sleep(waitMs);
          if (!(await isSchedulerEnabledByConfig())) {
            stopReason = '调度器已被系统配置关闭';
            break;
          }
          if (await hasActiveGeocodeJob()) {
            stopReason = '后台地理编码任务运行中，本轮暂停让出 LBS 配额';
            break;
          }
          result = await locationService.planRoute(
            storeLng,
            storeLat,
            cpResult.coords.longitude,
            cpResult.coords.latitude
          );
        }
        if (stopReason) break;
        totalProcessed++;

        if (result.success && result.duration) {
          consecutiveApiErrors = 0;
          await prisma.store.update({
            where: { id: store.id },
            data: {
              estimatedTravelMinutes: result.duration,
              routePlanFailCount: 0,
              routePlanLastError: null,
            },
          });
          totalSuccess++;
          console.log(`${LOG} ✓ Store ${store.code}: ${result.duration} min (${totalProcessed} processed)`);
        } else if (result.errorType === 'NO_ROUTE') {
          // 明确无可行路线：计入失败次数，达到上限后不再自动重试
          consecutiveApiErrors = 0;
          const failCount = await recordStoreFailure(store.id, result.error || '未找到可行路线');
          totalFailed++;
          console.log(`${LOG} ✗ Store ${store.code}: ${result.error} (fail ${failCount}/${MAX_ROUTE_PLAN_FAILURES})`);
        } else {
          // 接口/网络错误：只记录原因，不计入失败次数，下一轮自动重试
          consecutiveApiErrors++;
          await prisma.store.update({
            where: { id: store.id },
            data: { routePlanLastError: result.error || '接口错误' },
          });
          totalFailed++;
          console.log(`${LOG} ✗ Store ${store.code}: ${result.error} (api error ${consecutiveApiErrors}/${MAX_CONSECUTIVE_API_ERRORS}, not counted)`);
          if (consecutiveApiErrors >= MAX_CONSECUTIVE_API_ERRORS) {
            stopReason = `连续 ${consecutiveApiErrors} 次接口/网络错误，中止本轮，下一轮重试`;
            break;
          }
        }

        // 添加延迟避免超过QPS限制
        await sleep(qpsDelay);
      }

      if (stopReason) break;
    }
  } catch (error) {
    console.error(`${LOG} Task error:`, error);
  } finally {
    isTaskRunning = false;
    console.log(
      `${LOG} Task ended: ${totalProcessed} processed, ${totalSuccess} success, ${totalFailed} failed, ${totalSkipped} skipped` +
        (stopReason ? ` — ${stopReason}` : '')
    );
  }
}

// 检测并触发任务
async function checkAndTriggerTask() {
  // 如果已有任务在运行，跳过
  if (isTaskRunning) {
    return;
  }

  try {
    if (!(await isSchedulerEnabledByConfig())) {
      return;
    }

    if (await hasActiveGeocodeJob()) {
      console.log(`${LOG} Active geocode job detected, deferring route plan to share LBS QPS`);
      return;
    }

    const pendingCount = await prisma.store.count({ where: pendingStoreWhere() });

    if (pendingCount > 0) {
      console.log(`${LOG} Found ${pendingCount} pending stores, starting task...`);
      // 异步启动任务，不阻塞检测循环
      runFullRoutePlanTask();
    }
  } catch (error) {
    console.error(`${LOG} Check error:`, error);
  }
}

let schedulerInterval: NodeJS.Timeout | null = null;

/**
 * 启动路径规划定时任务调度器
 * 每 1 分钟检测一次，如果有待处理门店且没有任务在运行，则启动处理任务
 */
export function startRoutePlanScheduler() {
  if (schedulerInterval) {
    console.log(`${LOG} Already running`);
    return;
  }

  if (!isSchedulerEnabledByEnv()) {
    console.log(`${LOG} Disabled by ROUTE_PLAN_SCHEDULER_ENABLED, not starting`);
    return;
  }

  const providerType = getLBSProviderType();
  console.log(`${LOG} Starting scheduler (check interval: 1min, provider: ${providerType})...`);

  // 延迟 10 秒后开始第一次检测，等待数据库连接稳定
  setTimeout(() => {
    // 立即检测一次
    checkAndTriggerTask();

    // 设置定时器，每 1 分钟检测一次
    schedulerInterval = setInterval(checkAndTriggerTask, CHECK_INTERVAL_MS);
  }, 10000);
}

/**
 * 停止路径规划定时任务调度器
 */
export function stopRoutePlanScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
    console.log(`${LOG} Scheduler stopped`);
  }
}

/**
 * 获取任务运行状态
 */
export function isRoutePlanTaskRunning(): boolean {
  return isTaskRunning;
}

/**
 * 调度器整体状态（供状态接口使用）
 */
export async function getRoutePlanSchedulerStatus() {
  const enabledByEnv = isSchedulerEnabledByEnv();
  const [enabledByConfig, pendingCount, exhaustedCount, pausedByGeocode] = await Promise.all([
    isSchedulerEnabledByConfig(),
    prisma.store.count({ where: pendingStoreWhere() }),
    prisma.store.count({ where: exhaustedStoreWhere() }),
    hasActiveGeocodeJob(),
  ]);

  return {
    enabled: enabledByEnv && enabledByConfig,
    enabledByEnv,
    enabledByConfig,
    running: isTaskRunning,
    pausedByGeocode,
    pendingCount,
    exhaustedCount,
    maxFailures: MAX_ROUTE_PLAN_FAILURES,
  };
}
