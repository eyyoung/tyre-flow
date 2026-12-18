import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, standardMiddlewares } from '@/lib/middleware';
import { executeTransferTask } from '@/lib/transfer-generator';

// 触发生成转移记录
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return withMiddlewares(request, standardMiddlewares, async (ctx) => {
    if (ctx.user?.role !== 'ADMIN') {
      return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }

    try {
      const { id } = await params;
      const task = await ctx.prisma.transferTask.findUnique({
        where: { id },
        select: { id: true },
      });

      if (!task) {
        return NextResponse.json(
          { error: '转移任务不存在' },
          { status: 404 }
        );
      }

      // 有手工修改过的记录时，重新生成会覆盖它们：需要前端确认后带 force=1 再调用
      const force = new URL(request.url).searchParams.get('force') === '1';
      if (!force) {
        const editedCount = await ctx.prisma.transferRecord.count({
          where: { taskId: id, editedAt: { not: null } },
        });
        if (editedCount > 0) {
          return NextResponse.json(
            {
              error: `该任务有 ${editedCount} 条手工修改过的记录，重新生成会覆盖这些修改`,
              editedCount,
              requiresConfirm: true,
            },
            { status: 409 }
          );
        }
      }

      const summary = await executeTransferTask(id);

      return NextResponse.json({ message: '转移记录生成成功', summary });
    } catch (error) {
      console.error('Error generating transfer records:', error);
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '生成转移记录失败' },
        { status: 500 }
      );
    }
  });
}
