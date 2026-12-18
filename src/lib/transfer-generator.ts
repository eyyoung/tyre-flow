import prisma from "./db";
import { adjustToChineseTimezone, formatDateCN } from "./timezone";
import {
  assertSufficientInventory,
  getInventorySummary,
  toDateParam,
} from "./inventory";
import { createSeededRandom } from "./seeded-random";
import { MAX_MANUAL_LOSS_RATIO, MIN_TRIP_UNLOADING_KG } from "./transfer-rules";
import {
  getStaggeredWorkdayEndDate,
  getWorkDaysInRange,
} from "./staggered-workdays";

/** 单车装车净重上限 = 额定载重 × 105%（转移允许轻微超载） */
const MAX_LOAD_FACTOR = 1.05;
/** 各车卸车净重围绕平均值的随机波动幅度 */
const TRIP_WEIGHT_JITTER = 0.03;
/** 磅秤精度（kg） */
const SCALE_STEP_KG = 10;
/** 手填折损时，单车折损率最多为平均折损率的 2 倍 */
const MANUAL_LOSS_SPREAD = 2;

interface TransferRecordData {
  recordNo: string;
  vehicleId: string;
  transferDate: Date;
  destination: string;
  tireCount: number;
  loadingNetWeight: number;
  grossWeight: number;
  tareWeight: number;
  unloadingNetWeight: number;
  loss: number;
  weighbridgeNo: string;
}

interface GeneratorConfig {
  tireWeightKg: number;
  lossRatioMin: number;
  lossRatioMax: number;
}

export interface TransferGenerationResult {
  totalRecords: number;
  totalLoadingWeight: number;
  totalUnloadingWeight: number;
  totalLoss: number;
  vehiclesCount: number;
}

export interface TripBounds {
  /** 卸车净重下限（kg） */
  min: number;
  /** 卸车净重上限（kg） */
  max: number;
}

interface TransferVehicle {
  id: string;
  maxLoad: number;
  tareWeight: number;
  tareWeightVariance: number | null;
}

export interface TransferGenerationParams {
  /** 正在生成的任务；它自己的旧记录不参与编号和车辆占用的计算 */
  taskId?: string;
  collectionPointId: string;
  factoryId: string | null;
  startDate: Date;
  endDate: Date;
  /** 目标卸车净重（kg），生成结果的卸车净重合计严格等于该值 */
  targetUnloadingKg: number;
  /** 目标折损合计（kg）；给了就严格等于该值，为空时按系统损耗率随机 */
  targetLossKg?: number | null;
  factoryName?: string;
}

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function compactDate(date: Date): string {
  return formatLocalDate(date).replace(/-/g, "");
}

function formatTons(weightKg: number): string {
  return (weightKg / 1000).toFixed(2);
}

function randomInt(random: () => number, min: number, max: number): number {
  return Math.floor(random() * (max - min + 1)) + min;
}

function randomFloatBetween(
  random: () => number,
  min: number,
  max: number,
  decimals: number = 2
): number {
  const value = random() * (max - min) + min;
  return parseFloat(value.toFixed(decimals));
}

function shuffleInPlace<T>(items: T[], random: () => number): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(random, 0, i);
    [items[i], items[j]] = [items[j], items[i]];
  }
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * 将重量四舍五入到最近的 10kg（模拟磅秤精度）
 */
function roundToNearest10(value: number): number {
  return Math.round(value / SCALE_STEP_KG) * SCALE_STEP_KG;
}

function floorToNearest10(value: number): number {
  return Math.floor(value / SCALE_STEP_KG) * SCALE_STEP_KG;
}

async function getConfig(): Promise<GeneratorConfig> {
  const configs = await prisma.systemConfig.findMany();
  const configMap = new Map(configs.map((c) => [c.key, c.value]));

  return {
    tireWeightKg: parseFloat(configMap.get("tire_weight_kg") || "10"),
    lossRatioMin: parseFloat(configMap.get("loss_ratio_min") || "0.001"),
    lossRatioMax: parseFloat(configMap.get("loss_ratio_max") || "0.005"),
  };
}

function getMaxLoadingKg(vehicle: TransferVehicle): number {
  return floorToNearest10(vehicle.maxLoad * MAX_LOAD_FACTOR);
}

/**
 * 单车卸车净重范围：不低于 30 吨，且加上该车可能分到的最大折损后，装车净重不超过额定载重的 105%。
 * manualLossPerKg 为空时按系统最大损耗率预留；否则按手填折损（每公斤卸车净重的折损）的 2 倍预留。
 */
function getTripBounds(
  vehicle: TransferVehicle,
  lossRatioMax: number,
  manualLossPerKg: number | null
): TripBounds {
  const maxLoading = getMaxLoadingKg(vehicle);
  const max =
    manualLossPerKg === null
      ? floorToNearest10(maxLoading * (1 - lossRatioMax))
      : floorToNearest10(maxLoading / (1 + MANUAL_LOSS_SPREAD * manualLossPerKg));
  return { min: Math.min(MIN_TRIP_UNLOADING_KG, max), max };
}

/** 校验手填的折损合计（kg）：不为负，且不超过卸车净重合计的 3% */
export function assertValidTargetLoss(
  targetUnloadingKg: number,
  targetLossKg: number | null | undefined
): void {
  if (targetLossKg === null || targetLossKg === undefined) return;
  if (!Number.isFinite(targetLossKg) || targetLossKg < 0) {
    throw new Error("折损合计不能为负数");
  }
  if (targetLossKg > targetUnloadingKg * MAX_MANUAL_LOSS_RATIO) {
    throw new Error(
      `折损合计 ${formatTons(targetLossKg)} 吨超过卸车净重合计的 ${
        MAX_MANUAL_LOSS_RATIO * 100
      }%（${formatTons(targetUnloadingKg * MAX_MANUAL_LOSS_RATIO)} 吨），请检查是否填错`
    );
  }
}

/**
 * 计算车次：每车卸车净重都要落在 [tripMinKg, tripMaxKg] 内，
 * 在可行范围里选最接近“每车装满”的车次。
 */
export function planTripCount(
  targetKg: number,
  tripMinKg: number,
  tripMaxKg: number,
  nominalTripKg: number
): number {
  const minTrips = Math.max(1, Math.ceil(targetKg / tripMaxKg));
  const maxTrips = Math.floor(targetKg / tripMinKg);

  if (minTrips > maxTrips) {
    const options: string[] = [];
    if (maxTrips >= 1) {
      options.push(
        `${formatTons(maxTrips * tripMinKg)}~${formatTons(maxTrips * tripMaxKg)} 吨`
      );
    }
    options.push(
      `${formatTons((maxTrips + 1) * tripMinKg)}~${formatTons(
        (maxTrips + 1) * tripMaxKg
      )} 吨`
    );
    throw new Error(
      `目标卸车净重 ${formatTons(targetKg)} 吨无法拆成整车：每车卸车净重需在 ` +
        `${formatTons(tripMinKg)}~${formatTons(tripMaxKg)} 吨之间，` +
        `请改为 ${options.join(" 或 ")}`
    );
  }

  const preferredTrips = Math.round(targetKg / nominalTripKg);
  return Math.min(maxTrips, Math.max(minTrips, preferredTrips));
}

/**
 * 把总重拆到每一车：各车带随机波动，但合计严格等于 totalKg，且每车不越界。
 * 默认各车平均分；给了 weights 则按权重比例分。所有重量都是 10kg 的整数倍。
 */
export function distributeExactTotal(
  totalKg: number,
  bounds: TripBounds[],
  random: () => number,
  options: { weights?: number[]; label?: string } = {}
): number[] {
  const { weights, label = "目标卸车净重" } = options;
  const total = Math.round(totalKg / SCALE_STEP_KG);
  const lows = bounds.map((b) => Math.ceil(b.min / SCALE_STEP_KG));
  const highs = bounds.map((b) => Math.floor(b.max / SCALE_STEP_KG));

  if (bounds.length === 0 || total < sum(lows) || total > sum(highs)) {
    throw new Error(
      `${label} ${formatTons(totalKg)} 吨无法按现有车辆拆分到 ${bounds.length} 个车次`
    );
  }

  const mean = total / bounds.length;
  const weightSum = weights ? sum(weights) : 0;
  const units = bounds.map((_, i) => {
    const preferred =
      weights && weightSum > 0 ? (total * weights[i]) / weightSum : mean;
    const jitter = (random() * 2 - 1) * TRIP_WEIGHT_JITTER;
    return Math.min(highs[i], Math.max(lows[i], Math.round(preferred * (1 + jitter))));
  });

  // 把与目标的差额分摊到还有余量的车上，直到合计正好等于目标
  let diff = total - sum(units);
  while (diff !== 0) {
    const direction = Math.sign(diff);
    const adjustable = units
      .map((_, i) => i)
      .filter((i) => (direction > 0 ? units[i] < highs[i] : units[i] > lows[i]));
    shuffleInPlace(adjustable, random);

    const share = Math.max(1, Math.floor(Math.abs(diff) / adjustable.length));
    for (const i of adjustable) {
      if (diff === 0) break;
      const room = direction > 0 ? highs[i] - units[i] : units[i] - lows[i];
      const delta = Math.min(share, room, Math.abs(diff));
      units[i] += direction * delta;
      diff -= direction * delta;
    }
  }

  return units.map((unit) => unit * SCALE_STEP_KG);
}

/** 取某天最小的未占用序号 */
function takeNextIndex(used: Map<string, Set<number>>, dateKey: string): number {
  let taken = used.get(dateKey);
  if (!taken) {
    taken = new Set();
    used.set(dateKey, taken);
  }
  let index = 1;
  while (taken.has(index)) index++;
  taken.add(index);
  return index;
}

function addUsedIndex(
  used: Map<string, Set<number>>,
  dateKey: string,
  index: number
): void {
  if (!Number.isFinite(index)) return;
  if (!used.has(dateKey)) used.set(dateKey, new Set());
  used.get(dateKey)!.add(index);
}

/**
 * 生成转移台账数据
 *
 * - 卸车净重合计严格等于目标值，每车卸车净重不低于 30 吨、装车不超过额定载重 105%
 * - 随机数由“收集点 + 工厂 + 起止日期”决定：参数不变，重新生成的结果完全一样
 * - 记录编号按“收集点 + 日期”、磅单号按“工厂 + 日期”跨任务取未占用序号，避免多个任务撞号
 * - 派车时把其他任务当天已占用的车辆算进去，尽量不让同一辆车同一天跑多个任务
 */
export async function generateTransferData(
  params: TransferGenerationParams
): Promise<{ transferRecords: TransferRecordData[] }> {
  const {
    taskId,
    collectionPointId,
    factoryId,
    startDate,
    endDate,
    factoryName = "再生资源加工厂",
  } = params;
  const targetKg = roundToNearest10(params.targetUnloadingKg);
  const targetLossKg =
    params.targetLossKg === null || params.targetLossKg === undefined
      ? null
      : roundToNearest10(params.targetLossKg);
  assertValidTargetLoss(targetKg, targetLossKg);
  // 手填折损时，每公斤卸车净重对应的平均折损
  const manualLossPerKg = targetLossKg === null ? null : targetLossKg / targetKg;

  const config = await getConfig();

  const [transferVehicles, collectionPoint] = await Promise.all([
    prisma.vehicle.findMany({
      where: { collectionPointId, type: "TRANSFER", status: "ACTIVE" },
      select: {
        id: true,
        maxLoad: true,
        tareWeight: true,
        tareWeightVariance: true,
      },
      // 固定顺序，保证同样的参数生成同样的结果
      orderBy: { id: "asc" },
    }),
    prisma.collectionPoint.findUnique({
      where: { id: collectionPointId },
      select: { code: true },
    }),
  ]);

  if (!collectionPoint) {
    throw new Error("收集点不存在");
  }

  if (transferVehicles.length === 0) {
    throw new Error("该收集点没有可用的转移车辆");
  }

  const scheduleKey = `${collectionPoint.code}:${collectionPointId}`;
  const staggeredEndDate = getStaggeredWorkdayEndDate(
    startDate,
    endDate,
    scheduleKey
  );
  const workDays = getWorkDaysInRange(startDate, staggeredEndDate);

  if (workDays.length === 0) {
    throw new Error("所选日期范围内没有工作日");
  }

  // ---- 1. 车次 ----
  const vehicleBounds = new Map(
    transferVehicles.map((v) => [
      v.id,
      getTripBounds(v, config.lossRatioMax, manualLossPerKg),
    ])
  );
  const allBounds = [...vehicleBounds.values()];
  const avgTripMin = sum(allBounds.map((b) => b.min)) / allBounds.length;
  const avgTripMax = sum(allBounds.map((b) => b.max)) / allBounds.length;
  // 平均损耗占装车净重的比例
  const avgLossRatio =
    manualLossPerKg === null
      ? (config.lossRatioMin + config.lossRatioMax) / 2
      : manualLossPerKg / (1 + manualLossPerKg);
  const nominalTripKg =
    (sum(transferVehicles.map((v) => v.maxLoad)) / transferVehicles.length) *
    (1 - avgLossRatio);
  const totalTrips = planTripCount(
    targetKg,
    avgTripMin,
    avgTripMax,
    nominalTripKg
  );

  // ---- 2. 车次均匀分配到工作日（累积分配） ----
  const tripDays: Date[] = [];
  for (let dayIndex = 0; dayIndex < workDays.length; dayIndex++) {
    const targetAllocated = Math.round(
      ((dayIndex + 1) / workDays.length) * totalTrips
    );
    while (tripDays.length < targetAllocated) {
      tripDays.push(workDays[dayIndex]);
    }
  }

  // ---- 3. 读取其他任务已占用的编号和车辆 ----
  const dateKeys = workDays.map(compactDate);
  const otherTasksOnly = taskId ? { taskId: { not: taskId } } : {};
  const recordPrefix = (dateKey: string) =>
    `TR-${dateKey}-${collectionPoint.code}-`;
  const windowStart = adjustToChineseTimezone(workDays[0]);
  windowStart.setDate(windowStart.getDate() - 1);
  const windowEnd = adjustToChineseTimezone(workDays[workDays.length - 1]);
  windowEnd.setDate(windowEnd.getDate() + 2);

  const [existingRecordNos, existingWeighbridgeNos, existingVehicleTrips] =
    await Promise.all([
      prisma.transferRecord.findMany({
        where: {
          ...otherTasksOnly,
          OR: dateKeys.map((d) => ({ recordNo: { startsWith: recordPrefix(d) } })),
        },
        select: { recordNo: true },
      }),
      prisma.transferRecord.findMany({
        where: {
          ...otherTasksOnly,
          task: { factoryId },
          OR: dateKeys.map((d) => ({ weighbridgeNo: { startsWith: `WB${d}` } })),
        },
        select: { weighbridgeNo: true },
      }),
      prisma.transferRecord.findMany({
        where: {
          ...otherTasksOnly,
          vehicleId: { in: transferVehicles.map((v) => v.id) },
          transferDate: { gte: windowStart, lt: windowEnd },
        },
        select: { vehicleId: true, transferDate: true },
      }),
    ]);

  const usedRecordIndexes = new Map<string, Set<number>>();
  for (const { recordNo } of existingRecordNos) {
    const dateKey = recordNo.split("-")[1];
    addUsedIndex(usedRecordIndexes, dateKey, parseInt(recordNo.split("-").pop()!, 10));
  }

  const usedWeighbridgeIndexes = new Map<string, Set<number>>();
  for (const { weighbridgeNo } of existingWeighbridgeNos) {
    if (!weighbridgeNo) continue;
    addUsedIndex(
      usedWeighbridgeIndexes,
      weighbridgeNo.slice(2, 10),
      parseInt(weighbridgeNo.slice(10), 10)
    );
  }

  const vehicleDayUsage = new Map<string, number>();
  const usageKey = (vehicleId: string, dateKey: string) => `${vehicleId}|${dateKey}`;
  for (const trip of existingVehicleTrips) {
    const key = usageKey(trip.vehicleId, formatDateCN(trip.transferDate));
    vehicleDayUsage.set(key, (vehicleDayUsage.get(key) ?? 0) + 1);
  }

  // ---- 4. 派车：优先当天用得最少的车 ----
  const seedKey = [
    collectionPointId,
    factoryId ?? "",
    toDateParam(startDate),
    toDateParam(endDate),
  ].join("|");
  const scheduleRandom = createSeededRandom(`${seedKey}|schedule`);
  const weightRandom = createSeededRandom(`${seedKey}|weight`);
  const detailRandom = createSeededRandom(`${seedKey}|detail`);

  const tripVehicles = tripDays.map((day) => {
    const dayKey = formatLocalDate(day);
    const usageOf = (v: TransferVehicle) =>
      vehicleDayUsage.get(usageKey(v.id, dayKey)) ?? 0;
    const minUsage = Math.min(...transferVehicles.map(usageOf));
    const candidates = transferVehicles.filter((v) => usageOf(v) === minUsage);
    const vehicle = candidates[randomInt(scheduleRandom, 0, candidates.length - 1)];
    vehicleDayUsage.set(usageKey(vehicle.id, dayKey), minUsage + 1);
    return vehicle;
  });

  // ---- 5. 拆分重量：卸车净重合计严格等于目标 ----
  const unloadingWeights = distributeExactTotal(
    targetKg,
    tripVehicles.map((v) => vehicleBounds.get(v.id)!),
    weightRandom
  );

  // ---- 6. 每车的随机明细（抽取顺序固定：损耗率、皮重偏差、单条轮胎重量系数） ----
  const draws = tripVehicles.map((vehicle) => {
    const lossRatio = randomFloatBetween(
      detailRandom,
      config.lossRatioMin,
      config.lossRatioMax,
      5
    );
    const tareVariance = vehicle.tareWeightVariance || 50;
    const tareOffset = randomFloatBetween(detailRandom, -tareVariance, tareVariance);
    const tireFactor = randomFloatBetween(detailRandom, 0.9, 1.1);
    return { lossRatio, tareOffset, tireFactor };
  });

  // ---- 7. 折损 ----
  const losses =
    targetLossKg === null || manualLossPerKg === null
      ? // 自动：由卸车净重反推装车净重，装车 = 卸车 / (1 - 损耗率)
        unloadingWeights.map((unloading, i) => {
          const loading = Math.min(
            getMaxLoadingKg(tripVehicles[i]),
            Math.max(
              unloading,
              roundToNearest10(unloading / (1 - draws[i].lossRatio))
            )
          );
          return loading - unloading;
        })
      : // 手填：折损合计严格等于目标，按「卸车净重 × 随机损耗率」的比例分到各车
        distributeExactTotal(
          targetLossKg,
          unloadingWeights.map((unloading, i) => ({
            min: 0,
            max: Math.min(
              floorToNearest10(getMaxLoadingKg(tripVehicles[i]) - unloading),
              Math.ceil((MANUAL_LOSS_SPREAD * manualLossPerKg * unloading) / SCALE_STEP_KG) *
                SCALE_STEP_KG
            ),
          })),
          weightRandom,
          {
            weights: unloadingWeights.map((unloading, i) => unloading * draws[i].lossRatio),
            label: "折损合计",
          }
        );

  // ---- 8. 组装记录 ----
  const transferRecords = tripDays.map((workDay, i): TransferRecordData => {
    const vehicle = tripVehicles[i];
    const { tareOffset, tireFactor } = draws[i];
    const unloadingNetWeight = unloadingWeights[i];
    const loss = losses[i];
    const loadingNetWeight = unloadingNetWeight + loss;
    const dateKey = compactDate(workDay);

    // 皮重（带随机微调），毛重 = 卸车净重 + 皮重
    const tareWeight = roundToNearest10(vehicle.tareWeight + tareOffset);
    const grossWeight = roundToNearest10(unloadingNetWeight + tareWeight);

    const avgTireWeight = config.tireWeightKg * tireFactor;
    const tireCount = Math.max(500, Math.round(loadingNetWeight / avgTireWeight));

    const recordIndex = takeNextIndex(usedRecordIndexes, dateKey);
    const weighbridgeIndex = takeNextIndex(usedWeighbridgeIndexes, dateKey);

    return {
      recordNo: `${recordPrefix(dateKey)}${String(recordIndex).padStart(5, "0")}`,
      vehicleId: vehicle.id,
      transferDate: workDay,
      destination: factoryName,
      tireCount,
      loadingNetWeight,
      grossWeight,
      tareWeight,
      unloadingNetWeight,
      loss,
      weighbridgeNo: `WB${dateKey}${String(weighbridgeIndex).padStart(4, "0")}`,
    };
  });

  return { transferRecords };
}

/**
 * 执行转移台账生成任务。
 * 先生成并校验，再在一个事务里替换旧记录：生成失败时，已有的台账保持不变。
 */
export async function executeTransferTask(
  taskId: string
): Promise<TransferGenerationResult> {
  const task = await prisma.transferTask.findUnique({
    where: { id: taskId },
    include: { factory: { select: { name: true } } },
  });

  if (!task) {
    throw new Error("任务不存在");
  }

  const startedAt = new Date();

  try {
    const inventory = await getInventorySummary(prisma, {
      collectionPointId: task.collectionPointId,
      startDate: toDateParam(task.startDate),
      endDate: toDateParam(task.endDate),
      excludeTransferTaskId: taskId,
    });
    // 库存按装车净重出库：手填折损时装车净重合计 = 卸车 + 折损，可以先行校验
    assertSufficientInventory(
      task.targetTonnage + (task.targetLoss ?? 0),
      inventory
    );

    const { transferRecords } = await generateTransferData({
      taskId,
      collectionPointId: task.collectionPointId,
      factoryId: task.factoryId,
      startDate: task.startDate,
      endDate: task.endDate,
      targetUnloadingKg: task.targetTonnage,
      targetLossKg: task.targetLoss,
      factoryName: task.factory?.name ?? "再生资源加工厂",
    });

    const totalLoadingWeight = sum(transferRecords.map((r) => r.loadingNetWeight));
    const totalUnloadingWeight = sum(
      transferRecords.map((r) => r.unloadingNetWeight)
    );
    const totalLoss = sum(transferRecords.map((r) => r.loss));

    // 库存按装车净重出库，装车 = 卸车 + 途中损耗
    if (totalLoadingWeight > inventory.availableWeight) {
      throw new Error(
        `可转移库存不足：卸车净重 ${formatTons(totalUnloadingWeight)} 吨` +
          `加上途中损耗需装车 ${formatTons(totalLoadingWeight)} 吨，` +
          `当前可转移 ${formatTons(inventory.availableWeight)} 吨`
      );
    }

    await prisma.$transaction([
      prisma.transferRecord.deleteMany({ where: { taskId } }),
      prisma.transferRecord.createMany({
        data: transferRecords.map((r) => ({
          ...r,
          taskId,
          // 在保存前调整时间为中国时区
          transferDate: adjustToChineseTimezone(r.transferDate),
        })),
      }),
      prisma.transferTask.update({
        where: { id: taskId },
        data: {
          status: "COMPLETED",
          startedAt,
          completedAt: new Date(),
          errorMessage: null,
          actualTonnage: totalLoadingWeight,
          unloadingTonnage: totalUnloadingWeight,
          totalLoss,
        },
      }),
    ]);

    return {
      totalRecords: transferRecords.length,
      totalLoadingWeight,
      totalUnloadingWeight,
      totalLoss,
      vehiclesCount: new Set(transferRecords.map((r) => r.vehicleId)).size,
    };
  } catch (error) {
    // 已经生成过的任务保留原台账；从未成功生成的任务标记为失败
    if (task.status !== "COMPLETED") {
      await prisma.transferTask.update({
        where: { id: taskId },
        data: {
          status: "FAILED",
          errorMessage: error instanceof Error ? error.message : "未知错误",
        },
      });
    }
    throw error;
  }
}
