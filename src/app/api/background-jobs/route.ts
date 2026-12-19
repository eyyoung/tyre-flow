import { NextRequest, NextResponse } from 'next/server';
import { BackgroundJobType } from '@prisma/client';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import {
  enqueueBackgroundJob,
  listBackgroundJobs,
} from '@/lib/background-jobs';

const VALID_JOB_TYPES = new Set<string>([
  'STORE_GEOCODE',
  'STORE_TRANSLATE',
  'VEHICLE_TRANSLATE',
]);

export async function GET(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async () => {
    try {
      const { searchParams } = new URL(request.url);
      const collectionPointId = searchParams.get('collectionPointId') || undefined;
      const typeParam = searchParams.get('type') || undefined;
      const limitRaw = Number(searchParams.get('limit') || 10);
      const limit = Number.isFinite(limitRaw)
        ? Math.max(1, Math.min(20, Math.floor(limitRaw)))
        : 10;

      if (typeParam && !VALID_JOB_TYPES.has(typeParam)) {
        return NextResponse.json({ message: 'Invalid job type' }, { status: 400 });
      }

      const jobs = await listBackgroundJobs({
        collectionPointId,
        type: typeParam as BackgroundJobType | undefined,
        limit,
      });

      return NextResponse.json({ data: jobs });
    } catch (error) {
      console.error('List background jobs error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}

export async function POST(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async (ctx) => {
    try {
      const body = (await request.json()) as {
        type?: string;
        collectionPointId?: string;
        targetLanguage?: string;
        includeCollectionPoint?: boolean;
        targetIds?: string[];
        retryExhausted?: boolean;
      };

      const type = String(body.type || '').trim();
      const collectionPointId = String(body.collectionPointId || '').trim();

      if (!VALID_JOB_TYPES.has(type)) {
        return NextResponse.json({ message: 'Invalid job type' }, { status: 400 });
      }
      if (!collectionPointId) {
        return NextResponse.json(
          { message: 'Collection point ID is required' },
          { status: 400 }
        );
      }

      const result = await enqueueBackgroundJob({
        type: type as BackgroundJobType,
        collectionPointId,
        requestedById: ctx.user?.userId ?? null,
        targetLanguage: body.targetLanguage ?? null,
        includeCollectionPoint: body.includeCollectionPoint === true,
        targetIds: Array.isArray(body.targetIds) ? body.targetIds : null,
        retryExhausted: body.retryExhausted === true,
      });

      return NextResponse.json(
        {
          data: result.job,
          reused: result.reused,
          nothingToDo: result.nothingToDo,
        },
        { status: result.reused || result.nothingToDo ? 200 : 201 }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      console.error('Create background job error:', error);
      return NextResponse.json(
        { message },
        { status: message === 'Collection point not found' ? 404 : 500 }
      );
    }
  });
}
