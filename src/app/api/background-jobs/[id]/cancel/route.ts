import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import { cancelBackgroundJob, getBackgroundJob } from '@/lib/background-jobs';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  return withMiddlewares(request, adminMiddlewares, async () => {
    try {
      const { id } = await params;
      const existing = await getBackgroundJob(id);
      if (!existing) {
        return NextResponse.json({ message: 'Job not found' }, { status: 404 });
      }

      const { job, notRunning } = await cancelBackgroundJob(id);
      if (notRunning) {
        return NextResponse.json(
          { message: 'Job is not running', data: job },
          { status: 409 }
        );
      }

      return NextResponse.json({ data: job });
    } catch (error) {
      console.error('Cancel background job error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}
