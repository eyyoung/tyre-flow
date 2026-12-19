import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import {
  StagingExpiredError,
  commitStoreImport,
} from '@/lib/store-import-service';

export async function POST(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async (ctx) => {
    try {
      const body = (await request.json()) as {
        previewToken?: string;
        collectionPointId?: string;
        forceCityMismatch?: boolean;
        autoStartJobs?: boolean;
      };

      const previewToken = String(body.previewToken || '').trim();
      const collectionPointId = String(body.collectionPointId || '').trim();

      if (!previewToken) {
        return NextResponse.json(
          { message: 'Preview token is required' },
          { status: 400 }
        );
      }
      if (!collectionPointId) {
        return NextResponse.json(
          { message: 'Collection point ID is required' },
          { status: 400 }
        );
      }

      const result = await commitStoreImport({
        previewToken,
        collectionPointId,
        forceCityMismatch: body.forceCityMismatch === true,
        autoStartJobs: body.autoStartJobs !== false,
        requestedById: ctx.user?.userId ?? null,
      });

      if (result.blockedByCity) {
        return NextResponse.json(
          {
            code: 'CITY_MISMATCH',
            message: `${result.mismatchCount} of ${result.total} stores do not belong to ${result.collectionPointCity}; confirm the target collection point`,
            collectionPointCity: result.collectionPointCity,
            mismatchCount: result.mismatchCount,
            total: result.total,
          },
          { status: 400 }
        );
      }

      return NextResponse.json(result);
    } catch (error) {
      if (error instanceof StagingExpiredError) {
        return NextResponse.json(
          { code: 'STAGING_EXPIRED', message: error.message },
          { status: 410 }
        );
      }
      const message = error instanceof Error ? error.message : 'Internal server error';
      console.error('Commit store import error:', error);
      return NextResponse.json(
        { message },
        { status: message === 'Collection point not found' ? 400 : 500 }
      );
    }
  });
}
