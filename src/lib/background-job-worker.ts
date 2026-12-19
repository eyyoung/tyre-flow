/**
 * 后台数据任务 Worker（复用 tyre-flow-worker 进程）
 *
 * 启动两条相互独立、互不阻塞的 5 秒轮询循环：
 * 1. tickGeocodeLoop：顺序执行 STORE_GEOCODE 任务（控住腾讯/高德 LBS QPS）
 * 2. tickTranslateLoop：顺序执行 STORE_TRANSLATE / VEHICLE_TRANSLATE 任务（控住阿里云翻译 QPS）
 *
 * 启动时自动回收遗留的 PROCESSING 任务：
 * - 已请求停止的直接置为 CANCELLED
 * - 其余重新置回 PENDING，续跑时自动跳过已完成记录
 */

import { BackgroundJobType } from '@prisma/client';
import prisma from './db';
import {
  getApiKeyErrorMessage,
  getLocationService,
  getQPSDelay,
  type LocationServiceProvider,
} from './location-service';
import { formatCoords, hasCoords, isWithinChina } from './geo-bounds';
import { MAX_GEOCODE_FAILURES } from './geocode-constants';
import { pendingGeocodeStoreWhere } from './background-jobs';
import { buildDeduplicatedFullAddress } from './address-utils';
import {
  buildStoreFullAddress,
  createAlimtClient,
  isTranslationConfigured,
  storeNeedsTranslation,
  translateCollectionPointNow,
  translateSingleStore,
  translateSingleVehicle,
  vehicleNeedsTranslation,
} from './translation-service';

const POLL_INTERVAL_MS = 5_000;
const TRANSLATE_DELAY_MS = 100;
const MAX_CONSECUTIVE_API_ERRORS = 5;
const PROGRESS_FLUSH_EVERY = 5;
const LOG = '[BackgroundJobWorker]';

let geocodeInterval: NodeJS.Timeout | null = null;
let translateInterval: NodeJS.Timeout | null = null;
let isGeocodeRunning = false;
let isTranslateRunning = false;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const GEOCODE_RETRY_DELAYS_MS = [1500, 3000, 5000] as const;
const TRANSLATE_RETRY_DELAYS_MS = [1000, 2500] as const;

/** 地理编码带限流/临时网络错误指数退避重试（每次等待后检查取消标记） */
async function geocodeWithRetry(
  locationService: LocationServiceProvider,
  address: string,
  jobId: string
) {
  let result = await locationService.geocode(address);
  for (let attempt = 0; attempt < GEOCODE_RETRY_DELAYS_MS.length; attempt++) {
    if (
      result.success ||
      (result.errorType !== 'RATE_LIMIT' && result.errorType !== 'NETWORK')
    ) {
      break;
    }
    const waitMs = GEOCODE_RETRY_DELAYS_MS[attempt];
    console.warn(
      `${LOG} Geocode transient error (${result.errorType}), retry ${attempt + 1}/${GEOCODE_RETRY_DELAYS_MS.length} after ${waitMs}ms: ${result.error}`
    );
    await sleep(waitMs);
    if (await isJobCancelled(jobId)) {
      break;
    }
    result = await locationService.geocode(address);
  }
  return result;
}

/** 翻译单条带 API 错误指数退避重试（每次等待后检查取消标记） */
async function translateWithRetry<T extends { success: boolean; isApiError?: boolean; error?: string }>(
  fn: () => Promise<T>,
  jobId: string
): Promise<T> {
  let result = await fn();
  for (let attempt = 0; attempt < TRANSLATE_RETRY_DELAYS_MS.length; attempt++) {
    if (result.success || !result.isApiError) {
      break;
    }
    const waitMs = TRANSLATE_RETRY_DELAYS_MS[attempt];
    console.warn(
      `${LOG} Translate API error, retry ${attempt + 1}/${TRANSLATE_RETRY_DELAYS_MS.length} after ${waitMs}ms: ${result.error}`
    );
    await sleep(waitMs);
    if (await isJobCancelled(jobId)) {
      break;
    }
    result = await fn();
  }
  return result;
}

function parseTargetIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const ids = value.map((v) => String(v).trim()).filter(Boolean);
  return ids.length > 0 ? ids : null;
}

async function isJobCancelled(jobId: string): Promise<boolean> {
  const row = await prisma.backgroundJob.findUnique({
    where: { id: jobId },
    select: { cancelRequestedAt: true },
  });
  return Boolean(row?.cancelRequestedAt);
}

async function recoverStaleBackgroundJobs(): Promise<void> {
  const cancelled = await prisma.backgroundJob.updateMany({
    where: {
      status: 'PROCESSING',
      cancelRequestedAt: { not: null },
    },
    data: {
      status: 'CANCELLED',
      completedAt: new Date(),
    },
  });
  if (cancelled.count > 0) {
    console.log(`${LOG} Marked ${cancelled.count} stale job(s) as CANCELLED`);
  }

  const requeued = await prisma.backgroundJob.updateMany({
    where: { status: 'PROCESSING' },
    data: {
      status: 'PENDING',
      errorMessage: null,
    },
  });
  if (requeued.count > 0) {
    console.log(`${LOG} Requeued ${requeued.count} stale job(s)`);
  }
}

async function claimNextJob(types: BackgroundJobType[]): Promise<string | null> {
  const next = await prisma.backgroundJob.findFirst({
    where: {
      type: { in: types },
      status: 'PENDING',
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!next) return null;

  const claim = await prisma.backgroundJob.updateMany({
    where: { id: next.id, status: 'PENDING' },
    data: {
      status: 'PROCESSING',
      startedAt: new Date(),
      completedAt: null,
      errorMessage: null,
      processed: 0,
      succeeded: 0,
      failed: 0,
    },
  });
  return claim.count === 1 ? next.id : null;
}

/** 顺带给缺少合法坐标的收集点补齐地理编码；若实际发起了 API 请求返回 true */
async function ensureCollectionPointCoords(
  collectionPointId: string,
  locationService: LocationServiceProvider
): Promise<boolean> {
  const cp = await prisma.collectionPoint.findUnique({
    where: { id: collectionPointId },
  });
  if (!cp || hasCoords(cp.longitude, cp.latitude)) return false;

  const fullAddress = buildDeduplicatedFullAddress(cp);
  if (!fullAddress.trim()) return false;

  const res = await locationService.geocode(fullAddress);
  if (res.success && res.longitude && res.latitude) {
    if (isWithinChina(res.longitude, res.latitude)) {
      await prisma.collectionPoint.update({
        where: { id: cp.id },
        data: { longitude: res.longitude, latitude: res.latitude },
      });
      console.log(
        `${LOG} Geocoded collection point ${cp.code} -> ${formatCoords(res.longitude, res.latitude)}`
      );
    } else {
      console.warn(
        `${LOG} Collection point ${cp.code} geocoded out of China bounds: ${formatCoords(res.longitude, res.latitude)}`
      );
    }
  } else {
    console.warn(`${LOG} Collection point ${cp.code} geocode failed: ${res.error}`);
  }
  return true;
}

async function processGeocodeJob(jobId: string): Promise<void> {
  const job = await prisma.backgroundJob.findUnique({ where: { id: jobId } });
  if (!job) return;

  const locationService = await getLocationService();
  if (!locationService) {
    await prisma.backgroundJob.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        errorMessage: getApiKeyErrorMessage(),
        completedAt: new Date(),
      },
    });
    return;
  }

  const qpsDelay = getQPSDelay();
  const didCallCpApi = await ensureCollectionPointCoords(
    job.collectionPointId,
    locationService
  );
  if (didCallCpApi) {
    await sleep(qpsDelay);
  }

  const targetIds = parseTargetIds(job.targetIds);
  const stores = await prisma.store.findMany({
    where: targetIds
      ? {
          collectionPointId: job.collectionPointId,
          id: { in: targetIds },
          status: 'ACTIVE',
          isVirtual: false,
        }
      : pendingGeocodeStoreWhere(job.collectionPointId),
    orderBy: { id: 'asc' },
    select: {
      id: true,
      code: true,
      address: true,
      province: true,
      city: true,
      district: true,
    },
  });

  await prisma.backgroundJob.update({
    where: { id: jobId },
    data: { total: stores.length },
  });

  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let consecutiveApiErrors = 0;
  let lastError: string | null = null;
  let abortStatus: 'CANCELLED' | 'FAILED' | null = null;

  for (const store of stores) {
    if (await isJobCancelled(jobId)) {
      abortStatus = 'CANCELLED';
      break;
    }

    const fullAddress = buildStoreFullAddress(store);
    const result = await geocodeWithRetry(locationService, fullAddress, jobId);
    if (await isJobCancelled(jobId)) {
      abortStatus = 'CANCELLED';
      break;
    }
    processed++;

    if (result.success && result.longitude && result.latitude) {
      if (!isWithinChina(result.longitude, result.latitude)) {
        const err = `地理编码结果 ${formatCoords(result.longitude, result.latitude)} 不在中国范围内，未写入`;
        await prisma.store.update({
          where: { id: store.id },
          data: {
            geocodeFailCount: { increment: 1 },
            geocodeLastError: err,
          },
        });
        failed++;
        lastError = err;
        consecutiveApiErrors = 0;
      } else {
        await prisma.store.update({
          where: { id: store.id },
          data: {
            longitude: result.longitude,
            latitude: result.latitude,
            estimatedTravelMinutes: 0,
            routePlanFailCount: 0,
            routePlanLastError: null,
            geocodeFailCount: 0,
            geocodeLastError: null,
          },
        });
        succeeded++;
        consecutiveApiErrors = 0;
      }
    } else if (result.errorType === 'NOT_FOUND') {
      const err = result.error || '地址无法转换为坐标';
      await prisma.store.update({
        where: { id: store.id },
        data: {
          geocodeFailCount: { increment: 1 },
          geocodeLastError: err,
        },
      });
      failed++;
      lastError = err;
      consecutiveApiErrors = 0;
      console.log(
        `${LOG} Geocode NOT_FOUND ${store.code}: ${err} (max ${MAX_GEOCODE_FAILURES})`
      );
    } else {
      const err = result.error || '地理编码接口错误';
      await prisma.store.update({
        where: { id: store.id },
        data: { geocodeLastError: err },
      });
      failed++;
      lastError = err;
      consecutiveApiErrors++;
      console.warn(
        `${LOG} Geocode API/Network error ${store.code}: ${err} (${consecutiveApiErrors}/${MAX_CONSECUTIVE_API_ERRORS})`
      );
      if (consecutiveApiErrors >= MAX_CONSECUTIVE_API_ERRORS) {
        lastError = `连续 ${consecutiveApiErrors} 次接口/网络错误，已中止任务，请稍后重试：${err}`;
        abortStatus = 'FAILED';
        break;
      }
    }

    if (processed % PROGRESS_FLUSH_EVERY === 0 || processed === stores.length) {
      await prisma.backgroundJob.update({
        where: { id: jobId },
        data: { processed, succeeded, failed, errorMessage: lastError },
      });
    }

    if (processed < stores.length) {
      await sleep(qpsDelay);
    }
  }

  await prisma.backgroundJob.update({
    where: { id: jobId },
    data: {
      status: abortStatus || 'COMPLETED',
      processed,
      succeeded,
      failed,
      errorMessage: abortStatus === 'CANCELLED' ? null : lastError,
      completedAt: new Date(),
    },
  });

  console.log(
    `${LOG} Geocode job ${jobId} ${abortStatus || 'COMPLETED'}: ${processed}/${stores.length} (ok=${succeeded}, fail=${failed})`
  );
}

async function processStoreTranslateJob(jobId: string): Promise<void> {
  const job = await prisma.backgroundJob.findUnique({ where: { id: jobId } });
  if (!job) return;

  if (!isTranslationConfigured()) {
    await prisma.backgroundJob.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        errorMessage: 'Alibaba Cloud credentials not configured',
        completedAt: new Date(),
      },
    });
    return;
  }

  const targetLanguage = job.targetLanguage || 'en';
  const targetIds = parseTargetIds(job.targetIds);

  // 自动流水线顺带补齐收集点本身缺失译文（异常只记录日志，不阻塞门店翻译）
  if (job.includeCollectionPoint) {
    try {
      const cpRes = await translateCollectionPointNow(
        job.collectionPointId,
        targetLanguage,
        false
      );
      if (cpRes && cpRes.errors.length > 0) {
        console.warn(
          `${LOG} Collection point translation partial errors (${job.collectionPointId}): ${cpRes.errors.join('; ')}`
        );
      }
    } catch (error) {
      console.error(
        `${LOG} Collection point translation failed (${job.collectionPointId}):`,
        error
      );
    }
  }

  const rawStores = await prisma.store.findMany({
    where: targetIds
      ? {
          collectionPointId: job.collectionPointId,
          id: { in: targetIds },
          status: 'ACTIVE',
        }
      : {
          collectionPointId: job.collectionPointId,
          isVirtual: false,
          status: 'ACTIVE',
        },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      name: true,
      nameTranslations: true,
      address: true,
      addressTranslations: true,
      legalPerson: true,
      legalPersonTranslations: true,
      province: true,
      city: true,
      district: true,
    },
  });

  // 全量任务仅处理确实缺失目标语言译文的门店；指定 targetIds 时允许强制补齐/重翻
  const stores = targetIds
    ? rawStores
    : rawStores.filter((s) => storeNeedsTranslation(s, targetLanguage));

  await prisma.backgroundJob.update({
    where: { id: jobId },
    data: { total: stores.length },
  });

  const client = createAlimtClient();
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let consecutiveApiErrors = 0;
  let lastError: string | null = null;
  let abortStatus: 'CANCELLED' | 'FAILED' | null = null;

  for (const store of stores) {
    if (await isJobCancelled(jobId)) {
      abortStatus = 'CANCELLED';
      break;
    }

    const res = await translateWithRetry(
      () =>
        translateSingleStore(
          client,
          store,
          targetLanguage,
          Boolean(targetIds)
        ),
      jobId
    );
    if (await isJobCancelled(jobId)) {
      abortStatus = 'CANCELLED';
      break;
    }
    processed++;

    if (res.success) {
      succeeded++;
      consecutiveApiErrors = 0;
    } else {
      failed++;
      lastError = res.error || 'Translation failed';
      if (res.isApiError) {
        consecutiveApiErrors++;
        if (consecutiveApiErrors >= MAX_CONSECUTIVE_API_ERRORS) {
          lastError = `连续 ${consecutiveApiErrors} 次翻译接口错误，已中止任务，请稍后重试：${lastError}`;
          abortStatus = 'FAILED';
          break;
        }
      } else {
        consecutiveApiErrors = 0;
      }
    }

    if (processed % PROGRESS_FLUSH_EVERY === 0 || processed === stores.length) {
      await prisma.backgroundJob.update({
        where: { id: jobId },
        data: { processed, succeeded, failed, errorMessage: lastError },
      });
    }

    if (processed < stores.length) {
      await sleep(TRANSLATE_DELAY_MS);
    }
  }

  await prisma.backgroundJob.update({
    where: { id: jobId },
    data: {
      status: abortStatus || 'COMPLETED',
      processed,
      succeeded,
      failed,
      errorMessage: abortStatus === 'CANCELLED' ? null : lastError,
      completedAt: new Date(),
    },
  });

  console.log(
    `${LOG} Store translate job ${jobId} ${abortStatus || 'COMPLETED'}: ${processed}/${stores.length} (ok=${succeeded}, fail=${failed})`
  );
}

async function processVehicleTranslateJob(jobId: string): Promise<void> {
  const job = await prisma.backgroundJob.findUnique({ where: { id: jobId } });
  if (!job) return;

  if (!isTranslationConfigured()) {
    await prisma.backgroundJob.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        errorMessage: 'Alibaba Cloud credentials not configured',
        completedAt: new Date(),
      },
    });
    return;
  }

  const targetLanguage = job.targetLanguage || 'en';
  const targetIds = parseTargetIds(job.targetIds);

  const rawVehicles = await prisma.vehicle.findMany({
    where: targetIds
      ? {
          collectionPointId: job.collectionPointId,
          id: { in: targetIds },
          status: 'ACTIVE',
          driverName: { not: null },
        }
      : {
          collectionPointId: job.collectionPointId,
          status: 'ACTIVE',
          driverName: { not: null },
        },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      driverName: true,
      driverNameTranslations: true,
    },
  });

  const vehicles = targetIds
    ? rawVehicles
    : rawVehicles.filter((v) => vehicleNeedsTranslation(v, targetLanguage));

  await prisma.backgroundJob.update({
    where: { id: jobId },
    data: { total: vehicles.length },
  });

  const client = createAlimtClient();
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let consecutiveApiErrors = 0;
  let lastError: string | null = null;
  let abortStatus: 'CANCELLED' | 'FAILED' | null = null;

  for (const vehicle of vehicles) {
    if (await isJobCancelled(jobId)) {
      abortStatus = 'CANCELLED';
      break;
    }

    const res = await translateWithRetry(
      () =>
        translateSingleVehicle(
          client,
          vehicle,
          targetLanguage,
          Boolean(targetIds)
        ),
      jobId
    );
    if (await isJobCancelled(jobId)) {
      abortStatus = 'CANCELLED';
      break;
    }
    processed++;

    if (res.success) {
      succeeded++;
      consecutiveApiErrors = 0;
    } else {
      failed++;
      lastError = res.error || 'Translation failed';
      if (res.isApiError) {
        consecutiveApiErrors++;
        if (consecutiveApiErrors >= MAX_CONSECUTIVE_API_ERRORS) {
          lastError = `连续 ${consecutiveApiErrors} 次翻译接口错误，已中止任务，请稍后重试：${lastError}`;
          abortStatus = 'FAILED';
          break;
        }
      } else {
        consecutiveApiErrors = 0;
      }
    }

    if (processed % PROGRESS_FLUSH_EVERY === 0 || processed === vehicles.length) {
      await prisma.backgroundJob.update({
        where: { id: jobId },
        data: { processed, succeeded, failed, errorMessage: lastError },
      });
    }

    if (processed < vehicles.length) {
      await sleep(TRANSLATE_DELAY_MS);
    }
  }

  await prisma.backgroundJob.update({
    where: { id: jobId },
    data: {
      status: abortStatus || 'COMPLETED',
      processed,
      succeeded,
      failed,
      errorMessage: abortStatus === 'CANCELLED' ? null : lastError,
      completedAt: new Date(),
    },
  });

  console.log(
    `${LOG} Vehicle translate job ${jobId} ${abortStatus || 'COMPLETED'}: ${processed}/${vehicles.length} (ok=${succeeded}, fail=${failed})`
  );
}

async function tickGeocodeLoop(): Promise<void> {
  if (isGeocodeRunning) return;
  isGeocodeRunning = true;
  let jobId: string | null = null;
  try {
    jobId = await claimNextJob(['STORE_GEOCODE']);
    if (jobId) {
      await processGeocodeJob(jobId);
    }
  } catch (error) {
    console.error(`${LOG} Geocode loop error:`, error);
    if (jobId) {
      await prisma.backgroundJob
        .update({
          where: { id: jobId },
          data: {
            status: 'FAILED',
            errorMessage: error instanceof Error ? error.message : String(error),
            completedAt: new Date(),
          },
        })
        .catch(() => {});
    }
  } finally {
    isGeocodeRunning = false;
  }
}

async function tickTranslateLoop(): Promise<void> {
  if (isTranslateRunning) return;
  isTranslateRunning = true;
  let jobId: string | null = null;
  try {
    jobId = await claimNextJob(['STORE_TRANSLATE', 'VEHICLE_TRANSLATE']);
    if (!jobId) return;

    const job = await prisma.backgroundJob.findUnique({
      where: { id: jobId },
      select: { type: true },
    });
    if (!job) return;

    if (job.type === 'STORE_TRANSLATE') {
      await processStoreTranslateJob(jobId);
    } else if (job.type === 'VEHICLE_TRANSLATE') {
      await processVehicleTranslateJob(jobId);
    }
  } catch (error) {
    console.error(`${LOG} Translate loop error:`, error);
    if (jobId) {
      await prisma.backgroundJob
        .update({
          where: { id: jobId },
          data: {
            status: 'FAILED',
            errorMessage: error instanceof Error ? error.message : String(error),
            completedAt: new Date(),
          },
        })
        .catch(() => {});
    }
  } finally {
    isTranslateRunning = false;
  }
}

export function startBackgroundJobWorker(): void {
  if (geocodeInterval || translateInterval) {
    console.log(`${LOG} Already running`);
    return;
  }

  console.log(
    `${LOG} Starting geocode & translate loops (poll interval: ${POLL_INTERVAL_MS / 1000}s)`
  );
  void recoverStaleBackgroundJobs()
    .catch((error) => {
      console.error(`${LOG} Stale-job recovery failed:`, error);
    })
    .finally(() => {
      void tickGeocodeLoop();
      void tickTranslateLoop();
      geocodeInterval = setInterval(() => void tickGeocodeLoop(), POLL_INTERVAL_MS);
      translateInterval = setInterval(() => void tickTranslateLoop(), POLL_INTERVAL_MS);
    });
}

export function stopBackgroundJobWorker(): void {
  if (geocodeInterval) {
    clearInterval(geocodeInterval);
    geocodeInterval = null;
  }
  if (translateInterval) {
    clearInterval(translateInterval);
    translateInterval = null;
  }
}
