import { NextResponse } from 'next/server';
import { getRoutePlanSchedulerStatus } from '@/lib/route-plan-scheduler';

/**
 * 路径规划调度器状态查询 API
 * GET /api/cron/route-plan
 *
 * 返回开关状态、任务运行状态、待处理门店数量，以及因失败次数达到上限被搁置的门店数量
 */
export async function GET() {
  try {
    const status = await getRoutePlanSchedulerStatus();

    const message = !status.enabled
      ? `Scheduler is disabled (${!status.enabledByEnv ? 'env' : 'system config'}), ${status.pendingCount} stores pending`
      : status.running
        ? `Task is running, ${status.pendingCount} stores pending`
        : status.pendingCount > 0
          ? `${status.pendingCount} stores pending, task will start soon`
          : 'No stores need route planning';

    return NextResponse.json({
      ...status,
      isRunning: status.running,
      message,
    });
  } catch (error) {
    console.error('Route plan status error:', error);
    return NextResponse.json(
      { message: 'Internal server error', error: String(error) },
      { status: 500 }
    );
  }
}
