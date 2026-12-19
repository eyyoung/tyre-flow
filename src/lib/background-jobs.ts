/**
 * 后台任务管理（地理编码 / 门店翻译 / 司机翻译）
 *
 * 与 IsccExportJob 同构：任务状态持久化在 PostgreSQL 的 background_jobs 表中，
 * 由 tyre-flow-worker 进程轮询执行，Web 进程仅负责提交、查询和请求停止。
 */

import { BackgroundJobStatus, BackgroundJobType, Prisma } from '@prisma/client';
import prisma from './db';
import { MAX_GEOCODE_FAILURES } from './geocode-constants';
import {
  collectionPointNeedsTranslation,
  storeNeedsTranslation,
  vehicleNeedsTranslation,
} from './translation-service';

export const ACTIVE_BACKGROUND_JOB_STATUSES: BackgroundJobStatus[] = [
  'PENDING',
  'PROCESSING',
];

/** 待自动地理编码门店的查询条件（只处理非虚拟、ACTIVE、缺坐标且未搁置的门店） */
export function pendingGeocodeStoreWhere(
  collectionPointId?: string
): Prisma.StoreWhereInput {
  return {
    ...(collectionPointId ? { collectionPointId } : {}),
    isVirtual: false,
    status: 'ACTIVE',
    OR: [
      { longitude: null },
      { latitude: null },
      { longitude: 0 },
      { latitude: 0 },
    ],
    geocodeFailCount: { lt: MAX_GEOCODE_FAILURES },
  };
}

/** 因地理编码失败次数达上限而被搁置的门店条件 */
export function exhaustedGeocodeStoreWhere(
  collectionPointId?: string
): Prisma.StoreWhereInput {
  return {
    ...(collectionPointId ? { collectionPointId } : {}),
    isVirtual: false,
    status: 'ACTIVE',
    OR: [
      { longitude: null },
      { latitude: null },
      { longitude: 0 },
      { latitude: 0 },
    ],
    geocodeFailCount: { gte: MAX_GEOCODE_FAILURES },
  };
}

export interface EnqueueBackgroundJobInput {
  type: BackgroundJobType;
  collectionPointId: string;
  requestedById?: string | null;
  targetLanguage?: string | null;
  includeCollectionPoint?: boolean;
  targetIds?: string[] | null;
  /** 仅 STORE_GEOCODE 有效：为 true 时先清零搁置门店的失败计数再入队 */
  retryExhausted?: boolean;
}

export interface EnqueueBackgroundJobResult {
  job: Awaited<ReturnType<typeof prisma.backgroundJob.create>> | null;
  reused: boolean;
  nothingToDo: boolean;
}

function normalizeTargetIds(ids?: string[] | null): string[] | null {
  if (!ids || !Array.isArray(ids)) return null;
  const cleaned = [...new Set(ids.map((id) => String(id).trim()).filter(Boolean))];
  return cleaned.length > 0 ? cleaned : null;
}

/** 创建或复用后台任务 */
export async function enqueueBackgroundJob(
  input: EnqueueBackgroundJobInput
): Promise<EnqueueBackgroundJobResult> {
  const {
    type,
    collectionPointId,
    requestedById = null,
    includeCollectionPoint = false,
    retryExhausted = false,
  } = input;

  const targetIds = normalizeTargetIds(input.targetIds);
  const targetLanguage =
    type === 'STORE_GEOCODE' ? null : input.targetLanguage || 'en';

  const cp = await prisma.collectionPoint.findUnique({
    where: { id: collectionPointId },
  });
  if (!cp) {
    throw new Error('Collection point not found');
  }

  // 全量任务（未指定 targetIds 且非 retryExhausted）时，若已有活跃任务且未请求停止，直接复用
  if (!targetIds && !retryExhausted) {
    const existing = await prisma.backgroundJob.findFirst({
      where: {
        collectionPointId,
        type,
        targetLanguage,
        status: { in: ACTIVE_BACKGROUND_JOB_STATUSES },
        cancelRequestedAt: null,
        targetIds: { equals: Prisma.DbNull },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) {
      return { job: existing, reused: true, nothingToDo: false };
    }
  }

  let total = 0;

  if (type === 'STORE_GEOCODE') {
    if (targetIds) {
      await prisma.store.updateMany({
        where: {
          collectionPointId,
          id: { in: targetIds },
          status: 'ACTIVE',
          isVirtual: false,
        },
        data: { geocodeFailCount: 0, geocodeLastError: null },
      });
      total = await prisma.store.count({
        where: {
          collectionPointId,
          id: { in: targetIds },
          status: 'ACTIVE',
          isVirtual: false,
        },
      });
    } else {
      if (retryExhausted) {
        await prisma.store.updateMany({
          where: exhaustedGeocodeStoreWhere(collectionPointId),
          data: { geocodeFailCount: 0, geocodeLastError: null },
        });
      }
      total = await prisma.store.count({
        where: pendingGeocodeStoreWhere(collectionPointId),
      });
    }

    if (total === 0) {
      return { job: null, reused: false, nothingToDo: true };
    }
  } else if (type === 'STORE_TRANSLATE') {
    const lang = targetLanguage || 'en';
    if (targetIds) {
      total = await prisma.store.count({
        where: {
          collectionPointId,
          id: { in: targetIds },
          status: 'ACTIVE',
        },
      });
    } else {
      const stores = await prisma.store.findMany({
        where: {
          collectionPointId,
          isVirtual: false,
          status: 'ACTIVE',
        },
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
      total = stores.filter((s) => storeNeedsTranslation(s, lang)).length;
    }

    const cpNeeds =
      includeCollectionPoint && collectionPointNeedsTranslation(cp, lang);
    if (total === 0 && !cpNeeds) {
      return { job: null, reused: false, nothingToDo: true };
    }
  } else if (type === 'VEHICLE_TRANSLATE') {
    const lang = targetLanguage || 'en';
    if (targetIds) {
      total = await prisma.vehicle.count({
        where: {
          collectionPointId,
          id: { in: targetIds },
          status: 'ACTIVE',
          driverName: { not: null },
        },
      });
    } else {
      const vehicles = await prisma.vehicle.findMany({
        where: {
          collectionPointId,
          status: 'ACTIVE',
          driverName: { not: null },
        },
        select: {
          id: true,
          driverName: true,
          driverNameTranslations: true,
        },
      });
      total = vehicles.filter((v) => vehicleNeedsTranslation(v, lang)).length;
    }

    if (total === 0) {
      return { job: null, reused: false, nothingToDo: true };
    }
  }

  const job = await prisma.backgroundJob.create({
    data: {
      type,
      collectionPointId,
      requestedById,
      status: 'PENDING',
      targetLanguage,
      includeCollectionPoint: type === 'STORE_TRANSLATE' ? includeCollectionPoint : false,
      targetIds: targetIds ? targetIds : Prisma.DbNull,
      total,
      processed: 0,
      succeeded: 0,
      failed: 0,
    },
  });

  return { job, reused: false, nothingToDo: false };
}

/** 停止后台任务（与 ISCC 导出停止语义一致） */
export async function cancelBackgroundJob(id: string): Promise<{
  job: Awaited<ReturnType<typeof prisma.backgroundJob.findUnique>>;
  notRunning: boolean;
}> {
  const now = new Date();
  const cancelledWhilePending = await prisma.backgroundJob.updateMany({
    where: { id, status: 'PENDING' },
    data: {
      status: 'CANCELLED',
      cancelRequestedAt: now,
      completedAt: now,
    },
  });

  if (cancelledWhilePending.count === 0) {
    const requested = await prisma.backgroundJob.updateMany({
      where: { id, status: 'PROCESSING', cancelRequestedAt: null },
      data: { cancelRequestedAt: now },
    });
    if (requested.count === 0) {
      const current = await prisma.backgroundJob.findUnique({ where: { id } });
      const alreadyStopping =
        current?.status === 'PROCESSING' && Boolean(current.cancelRequestedAt);
      if (!alreadyStopping) {
        return { job: current, notRunning: true };
      }
    }
  }

  const updated = await prisma.backgroundJob.findUnique({ where: { id } });
  return { job: updated, notRunning: false };
}

export async function listBackgroundJobs(params: {
  collectionPointId?: string;
  type?: BackgroundJobType;
  limit?: number;
}) {
  const limit = Math.max(1, Math.min(20, Math.floor(params.limit ?? 10)));
  return prisma.backgroundJob.findMany({
    where: {
      ...(params.collectionPointId ? { collectionPointId: params.collectionPointId } : {}),
      ...(params.type ? { type: params.type } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
}

export async function getBackgroundJob(id: string) {
  return prisma.backgroundJob.findUnique({ where: { id } });
}
