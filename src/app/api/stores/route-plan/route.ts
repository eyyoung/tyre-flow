import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import { getLocationService, getApiKeyErrorMessage, getQPSDelay } from '@/lib/location-service';
import { isWithinChina, isPlausibleCoords, formatCoords } from '@/lib/geo-bounds';

interface RoutePlanRequest {
  id: string;
  longitude: number;
  latitude: number;
}

// 批量路径规划（管理员专用）
export async function POST(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async (ctx) => {
    try {
      const body = await request.json();
      const { stores, collectionPointId } = body as { 
        stores: RoutePlanRequest[];
        collectionPointId: string;
      };

      if (!stores || !Array.isArray(stores) || stores.length === 0) {
        return NextResponse.json(
          { message: 'No stores provided' },
          { status: 400 }
        );
      }

      if (!collectionPointId) {
        return NextResponse.json(
          { message: 'Collection point ID is required' },
          { status: 400 }
        );
      }

      // 获取收集点信息
      const collectionPoint = await ctx.prisma.collectionPoint.findUnique({
        where: { id: collectionPointId },
      });

      if (!collectionPoint) {
        return NextResponse.json(
          { message: '收集点不存在' },
          { status: 400 }
        );
      }

      // 获取位置服务
      const locationService = await getLocationService();
      if (!locationService) {
        return NextResponse.json(
          { message: getApiKeyErrorMessage() },
          { status: 400 }
        );
      }

      let destLng = collectionPoint.longitude;
      let destLat = collectionPoint.latitude;

      // 收集点坐标必须落在中国范围内，否则所有门店都会算出错误行程或全部失败
      if (destLng && destLat && !isWithinChina(destLng, destLat)) {
        return NextResponse.json(
          {
            message: `收集点坐标 ${formatCoords(destLng, destLat)} 不在中国范围内，请先在收集点管理中修正`,
          },
          { status: 400 }
        );
      }

      // 如果收集点没有坐标，先进行地理编码
      if (!destLng || !destLat) {
        // 需要先对收集点进行地理编码
        const fullAddress = [
          collectionPoint.province,
          collectionPoint.city,
          collectionPoint.district,
          collectionPoint.address,
        ].filter(Boolean).join('');
        
        const geocodeResult = await locationService.geocode(fullAddress);

        if (geocodeResult.success && geocodeResult.longitude && geocodeResult.latitude) {
          if (!isWithinChina(geocodeResult.longitude, geocodeResult.latitude)) {
            return NextResponse.json(
              {
                message: `收集点地理编码结果 ${formatCoords(geocodeResult.longitude, geocodeResult.latitude)} 不在中国范围内，请人工设置坐标`,
              },
              { status: 400 }
            );
          }
          destLng = geocodeResult.longitude;
          destLat = geocodeResult.latitude;

          // 更新收集点坐标
          await ctx.prisma.collectionPoint.update({
            where: { id: collectionPointId },
            data: { longitude: destLng, latitude: destLat },
          });
        } else {
          return NextResponse.json(
            { message: '无法获取收集点坐标，请先设置收集点的地理坐标' },
            { status: 400 }
          );
        }
      }

      const results: Array<{
        storeId: string;
        success: boolean;
        duration?: number;
        distance?: number;
        error?: string;
      }> = [];

      const qpsDelay = getQPSDelay();

      // 逐个处理（API有QPS限制）
      for (const store of stores) {
        // 门店坐标明显异常时不调用接口，直接记失败
        if (!isPlausibleCoords(store.longitude, store.latitude)) {
          const error = `门店坐标 ${formatCoords(store.longitude, store.latitude)} 无效或不在中国范围内`;
          results.push({ storeId: store.id, success: false, error });
          await ctx.prisma.store.update({
            where: { id: store.id },
            data: { routePlanFailCount: { increment: 1 }, routePlanLastError: error },
          });
          continue;
        }

        const result = await locationService.planRoute(
          store.longitude,
          store.latitude,
          destLng,
          destLat
        );

        results.push({
          storeId: store.id,
          ...result,
        });

        if (result.success && result.duration) {
          await ctx.prisma.store.update({
            where: { id: store.id },
            data: {
              estimatedTravelMinutes: result.duration,
              routePlanFailCount: 0,
              routePlanLastError: null,
            },
          });
        } else {
          // 失败不改门店坐标；只有"无可行路线"计入失败次数，接口/网络错误只记录原因
          await ctx.prisma.store.update({
            where: { id: store.id },
            data: {
              routePlanLastError: result.error || '路径规划失败',
              ...(result.errorType === 'NO_ROUTE'
                ? { routePlanFailCount: { increment: 1 } }
                : {}),
            },
          });
        }

        // 添加延迟避免超过QPS限制
        await new Promise(resolve => setTimeout(resolve, qpsDelay));
      }

      return NextResponse.json({ 
        results,
        collectionPointCoords: { longitude: destLng, latitude: destLat },
        provider: locationService.name,
      });
    } catch (error) {
      console.error('Route plan error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}
