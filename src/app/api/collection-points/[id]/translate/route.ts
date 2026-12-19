import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import {
  isTranslationConfigured,
  translateCollectionPointNow,
} from '@/lib/translation-service';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  return withMiddlewares(request, adminMiddlewares, async () => {
    try {
      if (!isTranslationConfigured()) {
        return NextResponse.json(
          { message: 'Alibaba Cloud credentials not configured' },
          { status: 500 }
        );
      }

      const { id } = await params;
      const body = (await request.json().catch(() => ({}))) as {
        targetLanguage?: string;
        force?: boolean;
      };
      const targetLanguage = body.targetLanguage || 'en';
      const force = body.force === true;

      const result = await translateCollectionPointNow(id, targetLanguage, force);
      if (!result) {
        return NextResponse.json(
          { message: 'Collection point not found' },
          { status: 404 }
        );
      }

      return NextResponse.json({
        data: result.collectionPoint,
        translatedFields: result.translatedFields,
        errors: result.errors,
      });
    } catch (error) {
      console.error('Translate collection point error:', error);
      return NextResponse.json(
        {
          message:
            error instanceof Error ? error.message : 'Internal server error',
        },
        { status: 500 }
      );
    }
  });
}
