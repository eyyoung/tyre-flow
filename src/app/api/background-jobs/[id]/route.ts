import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import { getBackgroundJob } from '@/lib/background-jobs';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  return withMiddlewares(request, adminMiddlewares, async () => {
    try {
      const { id } = await params;
      const job = await getBackgroundJob(id);
      if (!job) {
        return NextResponse.json({ message: 'Job not found' }, { status: 404 });
      }
      return NextResponse.json({ data: job });
    } catch (error) {
      console.error('Get background job error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}
