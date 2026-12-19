import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares, standardMiddlewares } from '@/lib/middleware';
import {
  createAlimtClient,
  isTranslationConfigured,
  toTranslationMap,
  translateSingleVehicle,
  vehicleNeedsTranslation,
} from '@/lib/translation-service';

// GET: 获取待翻译的车辆/司机列表（按 targetLanguage 精确判定）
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

      const allVehicles = await ctx.prisma.vehicle.findMany({
        where: {
          collectionPointId,
          status: 'ACTIVE',
          driverName: { not: null },
        },
        select: {
          id: true,
          plateNumber: true,
          type: true,
          driverName: true,
          driverNameTranslations: true,
          driverPhone: true,
        },
        orderBy: { createdAt: 'desc' },
      });

      let translatedCount = 0;
      const pendingIds = new Set<string>();
      for (const vehicle of allVehicles) {
        if (vehicleNeedsTranslation(vehicle, targetLanguage)) {
          pendingIds.add(vehicle.id);
        } else {
          translatedCount++;
        }
      }

      const filtered =
        status === 'pending'
          ? allVehicles.filter((v: (typeof allVehicles)[number]) => pendingIds.has(v.id))
          : status === 'translated'
          ? allVehicles.filter((v: (typeof allVehicles)[number]) => !pendingIds.has(v.id))
          : allVehicles;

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
          total: allVehicles.length,
          translated: translatedCount,
          pending: allVehicles.length - translatedCount,
        },
      });
    } catch (error) {
      console.error('Get vehicles for translation error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}

// POST: 批量翻译司机姓名（向后兼容同步接口）
export async function POST(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async (ctx) => {
    try {
      const body = await request.json();
      const { vehicleIds, targetLanguage = 'en', force = true } = body;

      if (!vehicleIds || !Array.isArray(vehicleIds) || vehicleIds.length === 0) {
        return NextResponse.json(
          { message: 'Vehicle IDs are required' },
          { status: 400 }
        );
      }

      if (!isTranslationConfigured()) {
        return NextResponse.json(
          { message: 'Alibaba Cloud credentials not configured' },
          { status: 500 }
        );
      }

      const vehicles = await ctx.prisma.vehicle.findMany({
        where: { id: { in: vehicleIds } },
        select: {
          id: true,
          driverName: true,
          driverNameTranslations: true,
        },
      });

      const client = createAlimtClient();
      const results = [];

      for (const vehicle of vehicles) {
        const res = await translateSingleVehicle(client, vehicle, targetLanguage, force);
        results.push(res);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      const successCount = results.filter((r) => r.success).length;
      const failedCount = results.filter((r) => !r.success).length;

      return NextResponse.json({
        results,
        summary: {
          total: vehicles.length,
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
      const { vehicleIds, targetLanguage } = body;

      if (!vehicleIds || !Array.isArray(vehicleIds) || vehicleIds.length === 0) {
        return NextResponse.json(
          { message: 'Vehicle IDs are required' },
          { status: 400 }
        );
      }

      if (targetLanguage) {
        const vehicles = await ctx.prisma.vehicle.findMany({
          where: { id: { in: vehicleIds } },
          select: {
            id: true,
            driverNameTranslations: true,
          },
        });

        for (const vehicle of vehicles) {
          const driverNameTranslations = toTranslationMap(vehicle.driverNameTranslations);
          delete driverNameTranslations[targetLanguage];

          await ctx.prisma.vehicle.update({
            where: { id: vehicle.id },
            data: {
              driverNameTranslations:
                Object.keys(driverNameTranslations).length > 0
                  ? driverNameTranslations
                  : null,
            },
          });
        }
      } else {
        await ctx.prisma.vehicle.updateMany({
          where: { id: { in: vehicleIds } },
          data: { driverNameTranslations: null },
        });
      }

      return NextResponse.json({
        count: vehicleIds.length,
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
