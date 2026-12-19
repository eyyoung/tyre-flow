import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares, standardMiddlewares } from '@/lib/middleware';
import {
  createAlimtClient,
  isTranslationConfigured,
  storeNeedsTranslation,
  toTranslationMap,
  translateSingleStore,
} from '@/lib/translation-service';

// GET: 获取待翻译的门店列表（按 targetLanguage 精确判定）
export async function GET(request: NextRequest) {
  return withMiddlewares(request, standardMiddlewares, async (ctx) => {
    try {
      const { searchParams } = new URL(request.url);
      const collectionPointId = searchParams.get('collectionPointId') || '';
      const status = searchParams.get('status') || ''; // 'translated', 'pending', ''
      const targetLanguage = searchParams.get('targetLanguage') || 'en';
      const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
      const pageSize = Math.max(1, parseInt(searchParams.get('pageSize') || '50', 10) || 50);

      if (!collectionPointId) {
        return NextResponse.json(
          { message: 'Collection point ID is required' },
          { status: 400 }
        );
      }

      const allStores = await ctx.prisma.store.findMany({
        where: {
          collectionPointId,
          isVirtual: false,
          status: 'ACTIVE',
        },
        select: {
          id: true,
          code: true,
          name: true,
          nameTranslations: true,
          address: true,
          addressTranslations: true,
          legalPerson: true,
          legalPersonTranslations: true,
          province: true,
          city: true,
          district: true,
        },
        orderBy: { createdAt: 'desc' },
      });

      let translatedCount = 0;
      const pendingIds = new Set<string>();
      for (const store of allStores) {
        if (storeNeedsTranslation(store, targetLanguage)) {
          pendingIds.add(store.id);
        } else {
          translatedCount++;
        }
      }

      const filtered =
        status === 'pending'
          ? allStores.filter((s: (typeof allStores)[number]) => pendingIds.has(s.id))
          : status === 'translated'
          ? allStores.filter((s: (typeof allStores)[number]) => !pendingIds.has(s.id))
          : allStores;

      const total = filtered.length;
      const start = (page - 1) * pageSize;
      const paged = filtered.slice(start, start + pageSize);

      return NextResponse.json({
        data: paged,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
        stats: {
          total: allStores.length,
          translated: translatedCount,
          pending: allStores.length - translatedCount,
        },
      });
    } catch (error) {
      console.error('Get stores for translation error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}

// POST: 批量翻译门店（向后兼容同步接口）
export async function POST(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async (ctx) => {
    try {
      const body = await request.json();
      const { storeIds, targetLanguage = 'en', force = true } = body;

      if (!storeIds || !Array.isArray(storeIds) || storeIds.length === 0) {
        return NextResponse.json(
          { message: 'Store IDs are required' },
          { status: 400 }
        );
      }

      if (!isTranslationConfigured()) {
        return NextResponse.json(
          { message: 'Alibaba Cloud credentials not configured' },
          { status: 500 }
        );
      }

      const stores = await ctx.prisma.store.findMany({
        where: { id: { in: storeIds } },
        select: {
          id: true,
          name: true,
          nameTranslations: true,
          address: true,
          addressTranslations: true,
          legalPerson: true,
          legalPersonTranslations: true,
          province: true,
          city: true,
          district: true,
        },
      });

      const client = createAlimtClient();
      const results = [];

      for (const store of stores) {
        const res = await translateSingleStore(client, store, targetLanguage, force);
        results.push(res);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      const successCount = results.filter((r) => r.success).length;
      const failedCount = results.filter((r) => !r.success).length;

      return NextResponse.json({
        results,
        summary: {
          total: stores.length,
          success: successCount,
          failed: failedCount,
        },
      });
    } catch (error) {
      console.error('Batch translate error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}

// DELETE: 清除翻译数据
export async function DELETE(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async (ctx) => {
    try {
      const body = await request.json();
      const { storeIds, targetLanguage } = body;

      if (!storeIds || !Array.isArray(storeIds) || storeIds.length === 0) {
        return NextResponse.json(
          { message: 'Store IDs are required' },
          { status: 400 }
        );
      }

      if (targetLanguage) {
        const stores = await ctx.prisma.store.findMany({
          where: { id: { in: storeIds } },
          select: {
            id: true,
            nameTranslations: true,
            addressTranslations: true,
            legalPersonTranslations: true,
          },
        });

        for (const store of stores) {
          const nameTranslations = toTranslationMap(store.nameTranslations);
          const addressTranslations = toTranslationMap(store.addressTranslations);
          const legalPersonTranslations = toTranslationMap(store.legalPersonTranslations);

          delete nameTranslations[targetLanguage];
          delete addressTranslations[targetLanguage];
          delete legalPersonTranslations[targetLanguage];

          await ctx.prisma.store.update({
            where: { id: store.id },
            data: {
              nameTranslations: Object.keys(nameTranslations).length > 0 ? nameTranslations : null,
              addressTranslations: Object.keys(addressTranslations).length > 0 ? addressTranslations : null,
              legalPersonTranslations: Object.keys(legalPersonTranslations).length > 0 ? legalPersonTranslations : null,
            },
          });
        }
      } else {
        await ctx.prisma.store.updateMany({
          where: { id: { in: storeIds } },
          data: {
            nameTranslations: null,
            addressTranslations: null,
            legalPersonTranslations: null,
          },
        });
      }

      return NextResponse.json({
        count: storeIds.length,
      });
    } catch (error) {
      console.error('Clear translations error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}
