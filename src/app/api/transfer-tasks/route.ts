import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { withMiddlewares, standardMiddlewares } from '@/lib/middleware';
import { assertValidTargetLoss, executeTransferTask } from '@/lib/transfer-generator';
import { assertSufficientInventory, getInventorySummary } from '@/lib/inventory';

const TASK_NO_MAX_ATTEMPTS = 3;

/**
 * 生成转移任务编号：TT-<开始日期>-<结束日期>-<序号>
 *
 * 序号取同一日期区间下已有编号的最大值 + 1，而不是全表总数 + 1：
 * 总数会因删除任务而回退，非管理员的 ctx.prisma 还会按收集点过滤，两者都会算出已被占用的编号。
 * 这里用未过滤的 prisma 查询，保证跨收集点、跨用户也不重号。
 */
async function nextTransferTaskNo(startStr: string, endStr: string): Promise<string> {
  const prefix = `TT-${startStr}-${endStr}-`;
  const existing = await prisma.transferTask.findMany({
    where: { taskNo: { startsWith: prefix } },
    select: { taskNo: true },
  });

  let maxSeq = 0;
  for (const { taskNo } of existing) {
    const seq = parseInt(taskNo.slice(prefix.length), 10);
    if (Number.isFinite(seq) && seq > maxSeq) {
      maxSeq = seq;
    }
  }

  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

function isTaskNoConflict(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002' &&
    (error.meta?.target as string[] | undefined)?.includes('taskNo') === true
  );
}

// 获取转移任务列表
export async function GET(request: NextRequest) {
  return withMiddlewares(request, standardMiddlewares, async (ctx) => {
    try {
      const { searchParams } = new URL(request.url);
      const page = parseInt(searchParams.get('page') || '1');
      const pageSize = parseInt(searchParams.get('pageSize') || '10');
      const status = searchParams.get('status') || '';
      const collectionPointId = searchParams.get('collectionPointId') || '';

      const where: Record<string, unknown> = {};

      if (status) {
        where.status = status;
      }

      if (collectionPointId) {
        where.collectionPointId = collectionPointId;
      }

      // ctx.prisma 已自动带收集点权限过滤
      const [total, data] = await Promise.all([
        ctx.prisma.transferTask.count({ where }),
        ctx.prisma.transferTask.findMany({
          where,
          include: {
            collectionPoint: {
              select: { id: true, name: true, code: true },
            },
            factory: {
              select: { id: true, name: true },
            },
            _count: {
              select: { transferRecords: true },
            },
          },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
      ]);

      return NextResponse.json({
        data,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      });
    } catch (error) {
      console.error('Error fetching transfer tasks:', error);
      return NextResponse.json(
        { error: '获取转移任务列表失败' },
        { status: 500 }
      );
    }
  });
}

// 创建转移任务并立即执行
export async function POST(request: NextRequest) {
  return withMiddlewares(request, standardMiddlewares, async (ctx) => {
    // 只有管理员可以创建任务
    if (ctx.user?.role !== 'ADMIN') {
      return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }

    try {
      const body = await request.json();
      const { collectionPointId, startDate, endDate, targetTonnage, targetLoss, factoryId } = body;
      // 目标重量为卸车净重（kg），按磅秤精度取整到 10kg
      const targetWeightKg = Math.round(parseFloat(String(targetTonnage)) / 10) * 10;
      // 折损合计（kg）可选：为空时按系统损耗率随机
      const targetLossKg =
        targetLoss === undefined || targetLoss === null || targetLoss === ''
          ? null
          : Math.round(parseFloat(String(targetLoss)) / 10) * 10;

      if (!collectionPointId || !startDate || !endDate || !targetTonnage || !factoryId) {
        return NextResponse.json(
          { error: '收集点、时间范围、目标重量和目标工厂为必填项' },
          { status: 400 }
        );
      }

      if (Number.isNaN(targetWeightKg) || targetWeightKg <= 0) {
        return NextResponse.json(
          { error: '目标重量必须大于 0' },
          { status: 400 }
        );
      }

      try {
        if (targetLossKg !== null && Number.isNaN(targetLossKg)) {
          throw new Error('折损合计格式不正确');
        }
        assertValidTargetLoss(targetWeightKg, targetLossKg);
      } catch (error) {
        return NextResponse.json(
          { error: error instanceof Error ? error.message : '折损合计不正确' },
          { status: 400 }
        );
      }

      // 检查收集点是否存在
      const collectionPoint = await ctx.prisma.collectionPoint.findUnique({
        where: { id: collectionPointId },
      });

      if (!collectionPoint) {
        return NextResponse.json(
          { error: '收集点不存在' },
          { status: 400 }
        );
      }

      // 检查工厂是否存在
      const factory = await ctx.prisma.factory.findUnique({
        where: { id: factoryId },
      });

      if (!factory) {
        return NextResponse.json(
          { error: '工厂不存在' },
          { status: 400 }
        );
      }

      // 检查是否有可用的转移车辆
      const transferVehicleCount = await ctx.prisma.vehicle.count({
        where: {
          collectionPointId,
          type: 'TRANSFER',
          status: 'ACTIVE',
        },
      });

      if (transferVehicleCount === 0) {
        return NextResponse.json(
          { error: '该收集点没有可用的转移车辆' },
          { status: 400 }
        );
      }

      const start = new Date(startDate);
      const end = new Date(endDate);

      if (start > end) {
        return NextResponse.json(
          { error: '开始日期不能晚于结束日期' },
          { status: 400 }
        );
      }

      // 检查是否已存在相同工厂、相同时间范围的任务
      const existingTask = await ctx.prisma.transferTask.findFirst({
        where: {
          collectionPointId,
          factoryId,
          startDate: start,
          endDate: end,
        },
      });

      if (existingTask) {
        return NextResponse.json(
          { error: '该收集点在此时间范围内已存在发往该工厂的转移任务' },
          { status: 400 }
        );
      }

      const inventory = await getInventorySummary(ctx.prisma, {
        collectionPointId,
        startDate,
        endDate,
      });

      try {
        // 装车净重合计 = 卸车 + 折损，按它扣库存
        assertSufficientInventory(targetWeightKg + (targetLossKg ?? 0), inventory);
      } catch (error) {
        return NextResponse.json(
          {
            error: error instanceof Error ? error.message : '可转移库存不足',
            inventory,
          },
          { status: 400 }
        );
      }

      // 生成任务编号并创建任务。编号查询与创建不在同一事务里，
      // 并发创建可能撞号（P2002），此时重新取号再试。
      const startStr = startDate.replace(/-/g, '');
      const endStr = endDate.replace(/-/g, '');
      let task;
      for (let attempt = 1; ; attempt++) {
        const taskNo = await nextTransferTaskNo(startStr, endStr);
        try {
          task = await ctx.prisma.transferTask.create({
            data: {
              taskNo,
              startDate: start,
              endDate: end,
              targetTonnage: targetWeightKg,
              targetLoss: targetLossKg,
              collectionPointId,
              factoryId,
            },
          });
          break;
        } catch (error) {
          if (attempt < TASK_NO_MAX_ATTEMPTS && isTaskNoConflict(error)) {
            console.warn(`转移任务编号 ${taskNo} 已被占用，重新取号（第 ${attempt} 次）`);
            continue;
          }
          throw error;
        }
      }

      // 立即执行生成任务；生成失败（如目标重量无法拆成整车）时撤销刚建的任务，不留下失败记录
      let summary;
      try {
        summary = await executeTransferTask(task.id);
      } catch (error) {
        await ctx.prisma.transferTask.delete({ where: { id: task.id } });
        return NextResponse.json(
          { error: error instanceof Error ? error.message : '生成转移记录失败', inventory },
          { status: 400 }
        );
      }

      return NextResponse.json({ task, summary, inventory }, { status: 201 });
    } catch (error) {
      console.error('Error creating transfer task:', error);
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '创建转移任务失败' },
        { status: 500 }
      );
    }
  });
}
