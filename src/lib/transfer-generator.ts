import prisma from "./db";
import { adjustToChineseTimezone, formatDateCN } from "./timezone";
import {
  assertSufficientInventory,
  getInventorySummary,
  toDateParam,
} from "./inventory";
import { createSeededRandom } from "./seeded-random";
import {
  MAX_MANUAL_LOSS_RATIO,
  MIN_TRIP_UNLOADING_KG,
  UNLOADING_TOTAL_TOLERANCE,
  getUnloadingTotalRange,
} from "./transfer-rules";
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
  /** 目标卸车净重（kg），生成结果的卸车净重合计在该值 ±3% 内浮动 */
  targetUnloadingKg: number;
  /** 目标折损合计（kg）；给了就严格等于该值，为空时按系统损耗率随机 */
  targetLossKg?: number | null;
  /** 可转移库存（kg）：装车净重合计不能超过它，卸车净重合计的浮动上限会相应收窄 */
  maxLoadingKg?: number;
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

function ceilToNearest10(value: number): number {
  return Math.ceil(value / SCALE_STEP_KG) * SCALE_STEP_KG;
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

export interface UnloadingPlan {
  /** 卸车净重合计（kg） */
  totalKg: number;
  /** 车次 */
  trips: number;
}

export interface UnloadingPlanParams {
  /** 用户填的目标卸车净重（kg），只用于报错提示 */
  targetKg: number;
  /** 卸车净重合计允许的范围（kg，10kg 的整数倍） */
  range: TripBounds;
  /** 随机抽到的合计（kg），拆得成整车时就用它 */
  desiredKg: number;
  tripMinKg: number;
  tripMaxKg: number;
  /** 每车“装满”时的卸车净重，用来挑车次 */
  nominalTripKg: number;
  /** 范围上限是否已按可转移库存收窄，只用于报错提示 */
  cappedByInventory?: boolean;
}

/**
 * 确定卸车净重合计和车次。
 *
 * 合计取 range 内随机抽到的 desiredKg；它拆不成整车时（每车卸车净重要落在
 * [tripMinKg, tripMaxKg] 内，车次少时相邻车次之间会有空档），挪到 range 内最近的可拆值。
 * 车次在可行范围里选最接近“每车装满”的。整个 range 都拆不成整车时报错，并给出可用的目标值。
 */
export function planUnloadingTotal(params: UnloadingPlanParams): UnloadingPlan {
  const { range, desiredKg, tripMinKg, tripMaxKg, nominalTripKg } = params;
  // 合计为 totalKg 时可行的车次区间；容差用来吸收浮点误差
  const tripRange = (totalKg: number) => ({
    low: Math.max(1, Math.ceil(totalKg / tripMaxKg - 1e-9)),
    high: Math.floor(totalKg / tripMinKg + 1e-9),
  });

  const overall = {
    low: tripRange(range.min).low,
    high: tripRange(range.max).high,
  };
  if (overall.low > overall.high) {
    throw new Error(unsplittableTargetMessage(params, overall.high));
  }

  let totalKg = Math.min(range.max, Math.max(range.min, roundToNearest10(desiredKg)));
  let { low, high } = tripRange(totalKg);

  if (low > high) {
    // 落在 high 车次的上限和 high + 1 车次的下限之间：取离抽到的值更近的一边
    const candidates: number[] = [];
    if (high >= 1 && high >= overall.low) {
      candidates.push(Math.max(range.min, floorToNearest10(high * tripMaxKg)));
    }
    if (low <= overall.high) {
      candidates.push(Math.min(range.max, ceilToNearest10(low * tripMinKg)));
    }
    totalKg = candidates.reduce((best, candidate) =>
      Math.abs(candidate - desiredKg) < Math.abs(best - desiredKg) ? candidate : best
    );
    ({ low, high } = tripRange(totalKg));
  }

  const preferredTrips = Math.round(totalKg / nominalTripKg);
  return { totalKg, trips: Math.min(high, Math.max(low, preferredTrips)) };
}

/** 目标拆不成整车时的提示：给出 maxTrips 车和 maxTrips + 1 车各自能用的目标范围 */
function unsplittableTargetMessage(params: UnloadingPlanParams, maxTrips: number): string {
  const { targetKg, range, tripMinKg, tripMaxKg, cappedByInventory } = params;
  // n 车能拆出的合计是 [n × 下限, n × 上限]；目标浮动 ±3% 后与之相交即可。两端各让 10kg 防止取整踩线
  const targetRangeFor = (trips: number) =>
    `${formatTons(ceilToNearest10((trips * tripMinKg) / (1 + UNLOADING_TOTAL_TOLERANCE)) + SCALE_STEP_KG)}~` +
    `${formatTons(floorToNearest10((trips * tripMaxKg) / (1 - UNLOADING_TOTAL_TOLERANCE)) - SCALE_STEP_KG)} 吨`;
  const options = maxTrips >= 1 ? [targetRangeFor(maxTrips)] : [];
  options.push(targetRangeFor(maxTrips + 1));

  return (
    `目标卸车净重 ${formatTons(targetKg)} 吨无法拆成整车：卸车净重合计需在 ` +
    `${formatTons(range.min)}~${formatTons(range.max)} 吨之间（目标 ±${
      UNLOADING_TOTAL_TOLERANCE * 100
    }%${cappedByInventory ? "，上限受可转移库存限制" : ""}），每车卸车净重需在 ` +
    `${formatTons(tripMinKg)}~${formatTons(tripMaxKg)} 吨之间，请把目标改为 ${options.join(" 或 ")}`
  );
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
 * - 卸车净重合计在目标值 ±3% 内随机浮动（不超过可转移库存），每车卸车净重不低于 30 吨、装车不超过额定载重 105%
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

  // 随机数：同样的“收集点 + 工厂 + 起止日期”总是得到同样的结果。各用途分开取，互不影响
  const seedKey = [
    collectionPointId,
    factoryId ?? "",
    toDateParam(startDate),
    toDateParam(endDate),
  ].join("|");
  const totalRandom = createSeededRandom(`${seedKey}|total`);
  const scheduleRandom = createSeededRandom(`${seedKey}|schedule`);
  const weightRandom = createSeededRandom(`${seedKey}|weight`);
  const detailRandom = createSeededRandom(`${seedKey}|detail`);

  // ---- 1. 卸车净重合计和车次 ----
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

  const targetRange = getUnloadingTotalRange(targetKg);
  const range: TripBounds = { ...targetRange };
  let cappedByInventory = false;
  if (params.maxLoadingKg !== undefined) {
    // 装车净重合计不能超过可转移库存。手填折损时装车 = 卸车 + 折损；
    // 自动折损时每车装车最多为 卸车 / (1 - 最大损耗率)，再加上每车 10kg 的取整余量
    const maxTrips = Math.floor(range.max / avgTripMin);
    const inventoryCap =
      targetLossKg !== null
        ? floorToNearest10(params.maxLoadingKg - targetLossKg)
        : floorToNearest10(
            (params.maxLoadingKg - SCALE_STEP_KG * maxTrips) * (1 - config.lossRatioMax)
          );
    if (inventoryCap < range.min) {
      throw new Error(
        `可转移库存不足：卸车净重合计最少 ${formatTons(range.min)} 吨（目标下浮 ${
          UNLOADING_TOTAL_TOLERANCE * 100
        }%），加上途中损耗后超过当前可转移的 ${formatTons(params.maxLoadingKg)} 吨`
      );
    }
    if (inventoryCap < range.max) {
      range.max = inventoryCap;
      cappedByInventory = true;
    }
  }

  // 在完整的 ±3% 范围里抽，再收进库存上限：库存充足时结果与库存多少无关
  const plan = planUnloadingTotal({
    targetKg,
    range,
    desiredKg: targetRange.min + totalRandom() * (targetRange.max - targetRange.min),
    tripMinKg: avgTripMin,
    tripMaxKg: avgTripMax,
    nominalTripKg,
    cappedByInventory,
  });
  const totalTrips = plan.trips;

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

  // ---- 5. 拆分重量：各车卸车净重之和等于第 1 步定下的合计 ----
  // 车次是按各车平均上下限算的；派车后按实际车辆的上下限再收一次，混用不同载重的车时也拆得开
  const tripBounds = tripVehicles.map((v) => vehicleBounds.get(v.id)!);
  const feasibleMin = Math.max(range.min, sum(tripBounds.map((b) => b.min)));
  const feasibleMax = Math.min(range.max, sum(tripBounds.map((b) => b.max)));
  const unloadingTotalKg =
    feasibleMin <= feasibleMax
      ? Math.min(feasibleMax, Math.max(feasibleMin, plan.totalKg))
      : plan.totalKg;
  const unloadingWeights = distributeExactTotal(
    unloadingTotalKg,
    tripBounds,
    weightRandom,
    { label: "卸车净重合计" }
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
    // 库存按装车净重出库，先校验目标本身放得下（装车 = 卸车 + 折损）；
    // 合计向上浮动的部分在生成时按库存收窄，不会因为浮动超出库存而失败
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
      maxLoadingKg: inventory.availableWeight,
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
