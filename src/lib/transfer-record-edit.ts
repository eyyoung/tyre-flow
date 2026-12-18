import prisma from "./db";
import { getInventorySummary, toDateParam } from "./inventory";

/** 手工修改转移记录时的业务错误，status 对应返回给前端的 HTTP 状态码 */
export class TransferRecordEditError extends Error {
  constructor(message: string, public readonly status: number = 400) {
    super(message);
  }
}

export interface TransferRecordWeightInput {
  /** 装车净重（kg） */
  loadingNetWeight: number;
  /** 卸车净重（kg） */
  unloadingNetWeight: number;
}

function formatTons(weightKg: number): string {
  return (weightKg / 1000).toFixed(2);
}

/**
 * 手工修改单条转移记录的装车、卸车净重：
 * 折损 = 装车 − 卸车，毛重 = 卸车 + 皮重，轮胎条数按装车净重等比例调整，
 * 并重算任务的装车、卸车、折损合计。记录会标上修改时间，重新生成任务前需要确认。
 */
export async function updateTransferRecordWeights(
  taskId: string,
  recordId: string,
  input: TransferRecordWeightInput
) {
  const loading = Math.round(Number(input.loadingNetWeight));
  const unloading = Math.round(Number(input.unloadingNetWeight));

  if (!Number.isFinite(loading) || !Number.isFinite(unloading) || loading <= 0 || unloading <= 0) {
    throw new TransferRecordEditError("装车净重和卸车净重必须大于 0");
  }
  if (unloading > loading) {
    throw new TransferRecordEditError("卸车净重不能大于装车净重（折损不能为负）");
  }

  const record = await prisma.transferRecord.findFirst({
    where: { id: recordId, taskId },
    include: { task: true },
  });
  if (!record) {
    throw new TransferRecordEditError("转移记录不存在", 404);
  }

  // 装车净重增加时，本任务装车合计不能超过可转移库存（其他任务已扣除）
  if (loading > record.loadingNetWeight) {
    const [current, inventory] = await Promise.all([
      prisma.transferRecord.aggregate({
        where: { taskId },
        _sum: { loadingNetWeight: true },
      }),
      getInventorySummary(prisma, {
        collectionPointId: record.task.collectionPointId,
        startDate: toDateParam(record.task.startDate),
        endDate: toDateParam(record.task.endDate),
        excludeTransferTaskId: taskId,
      }),
    ]);
    const taskLoading =
      (current._sum.loadingNetWeight ?? 0) - record.loadingNetWeight + loading;
    if (taskLoading > inventory.availableWeight) {
      throw new TransferRecordEditError(
        `可转移库存不足：修改后本任务装车净重合计 ${formatTons(taskLoading)} 吨，` +
          `当前可转移 ${formatTons(inventory.availableWeight)} 吨`
      );
    }
  }

  const tireCount = Math.max(
    1,
    Math.round((record.tireCount * loading) / record.loadingNetWeight)
  );

  return prisma.$transaction(async (tx) => {
    const updated = await tx.transferRecord.update({
      where: { id: recordId },
      data: {
        loadingNetWeight: loading,
        unloadingNetWeight: unloading,
        loss: loading - unloading,
        grossWeight: unloading + record.tareWeight,
        tireCount,
        editedAt: new Date(),
      },
      include: { vehicle: { select: { plateNumber: true } } },
    });

    const totals = await tx.transferRecord.aggregate({
      where: { taskId },
      _sum: { loadingNetWeight: true, unloadingNetWeight: true, loss: true },
    });
    const task = await tx.transferTask.update({
      where: { id: taskId },
      data: {
        actualTonnage: totals._sum.loadingNetWeight ?? 0,
        unloadingTonnage: totals._sum.unloadingNetWeight ?? 0,
        totalLoss: totals._sum.loss ?? 0,
      },
      select: {
        id: true,
        actualTonnage: true,
        unloadingTonnage: true,
        totalLoss: true,
      },
    });

    return { record: updated, task };
  });
}
