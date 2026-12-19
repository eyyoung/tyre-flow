import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import prisma from '@/lib/db';
import { getCityCoords, resolveStoreRegion } from '@/lib/china-regions';
import { isPlausibleCoords } from '@/lib/geo-bounds';

const UNKNOWN_CITY = '未识别城市';
const UNKNOWN_DISTRICT = '未区分区县';
const MAX_DUPLICATE_GROUPS = 200;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export async function GET(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async () => {
    try {
      const [collectionPoints, stores] = await Promise.all([
        prisma.collectionPoint.findMany({
          select: {
            id: true,
            code: true,
            name: true,
            province: true,
            city: true,
            district: true,
            address: true,
            longitude: true,
            latitude: true,
            status: true,
          },
          orderBy: { code: 'asc' },
        }),
        prisma.store.findMany({
          where: {
            isVirtual: false,
            status: 'ACTIVE',
          },
          select: {
            id: true,
            code: true,
            name: true,
            businessLicense: true,
            legalPerson: true,
            contactPhone: true,
            province: true,
            city: true,
            district: true,
            address: true,
            longitude: true,
            latitude: true,
            collectionPointId: true,
          },
        }),
      ]);

      const cpById = new Map(collectionPoints.map((cp) => [cp.id, cp]));

      // 每个收集点的解析后坐标与所在城市
      const cpResolved = collectionPoints.map((cp) => {
        const region = resolveStoreRegion(cp);
        const coords: [number, number] | null = isPlausibleCoords(
          cp.longitude,
          cp.latitude
        )
          ? [cp.longitude as number, cp.latitude as number]
          : getCityCoords(region.city || cp.city);
        return {
          ...cp,
          resolvedProvince: region.province,
          resolvedCity: region.city || cp.city,
          coords,
        };
      });
      const cpResolvedMap = new Map(cpResolved.map((cp) => [cp.id, cp]));

      // 城市 -> 聚合信息
      interface CityDistrictAgg {
        storeCount: number;
        cpCounts: Map<string, number>;
      }
      interface CityAgg {
        city: string;
        province: string | null;
        storeCount: number;
        lngs: number[];
        lats: number[];
        byCp: Map<string, { storeCount: number; districts: Map<string, number> }>;
        byDistrict: Map<string, CityDistrictAgg>;
      }
      const cityAggMap = new Map<string, CityAgg>();

      // 收集点 -> 覆盖城市
      const cpCitiesMap = new Map<
        string,
        Map<string, { province: string | null; storeCount: number; districts: Map<string, number> }>
      >();

      // 重复检测分组
      interface DupItem {
        storeId: string;
        storeCode: string;
        storeName: string;
        address: string;
        collectionPointId: string;
        collectionPointCode: string;
        collectionPointName: string;
      }
      const licenseGroups = new Map<string, DupItem[]>();
      const nameAddressGroups = new Map<string, DupItem[]>();

      let uncategorizedStoresCount = 0;

      for (const store of stores) {
        const cp = cpById.get(store.collectionPointId);
        if (!cp) continue;

        const region = resolveStoreRegion(store);
        const cityKey = region.city || UNKNOWN_CITY;
        const districtKey = region.district || UNKNOWN_DISTRICT;

        if (cityKey === UNKNOWN_CITY) {
          uncategorizedStoresCount++;
        }

        // 城市聚合
        let cAgg = cityAggMap.get(cityKey);
        if (!cAgg) {
          cAgg = {
            city: cityKey,
            province: region.province,
            storeCount: 0,
            lngs: [],
            lats: [],
            byCp: new Map(),
            byDistrict: new Map(),
          };
          cityAggMap.set(cityKey, cAgg);
        }
        cAgg.storeCount++;
        if (!cAgg.province && region.province) {
          cAgg.province = region.province;
        }
        if (isPlausibleCoords(store.longitude, store.latitude)) {
          cAgg.lngs.push(store.longitude as number);
          cAgg.lats.push(store.latitude as number);
        }

        let cCp = cAgg.byCp.get(cp.id);
        if (!cCp) {
          cCp = { storeCount: 0, districts: new Map() };
          cAgg.byCp.set(cp.id, cCp);
        }
        cCp.storeCount++;
        cCp.districts.set(districtKey, (cCp.districts.get(districtKey) || 0) + 1);

        let dAgg = cAgg.byDistrict.get(districtKey);
        if (!dAgg) {
          dAgg = { storeCount: 0, cpCounts: new Map() };
          cAgg.byDistrict.set(districtKey, dAgg);
        }
        dAgg.storeCount++;
        dAgg.cpCounts.set(cp.id, (dAgg.cpCounts.get(cp.id) || 0) + 1);

        // 收集点聚合
        let cpCityMap = cpCitiesMap.get(cp.id);
        if (!cpCityMap) {
          cpCityMap = new Map();
          cpCitiesMap.set(cp.id, cpCityMap);
        }
        let cpCityEntry = cpCityMap.get(cityKey);
        if (!cpCityEntry) {
          cpCityEntry = {
            province: region.province,
            storeCount: 0,
            districts: new Map(),
          };
          cpCityMap.set(cityKey, cpCityEntry);
        }
        cpCityEntry.storeCount++;
        cpCityEntry.districts.set(
          districtKey,
          (cpCityEntry.districts.get(districtKey) || 0) + 1
        );

        // 重复检测入桶
        const dupItem: DupItem = {
          storeId: store.id,
          storeCode: store.code,
          storeName: store.name,
          address: store.address,
          collectionPointId: cp.id,
          collectionPointCode: cp.code,
          collectionPointName: cp.name,
        };
        if (store.businessLicense) {
          const list = licenseGroups.get(store.businessLicense) || [];
          list.push(dupItem);
          licenseGroups.set(store.businessLicense, list);
        }
        const naKey = `${store.name}|${store.address}`;
        const naList = nameAddressGroups.get(naKey) || [];
        naList.push(dupItem);
        nameAddressGroups.set(naKey, naList);
      }

      // 构建城市结果列表（排除“未识别城市”的地图坐标）
      const cities = [...cityAggMap.values()]
        .map((cAgg) => {
          const coords: [number, number] | null =
            cAgg.city === UNKNOWN_CITY
              ? null
              : cAgg.lngs.length > 0
              ? [
                  Number(median(cAgg.lngs).toFixed(6)),
                  Number(median(cAgg.lats).toFixed(6)),
                ]
              : getCityCoords(cAgg.city);

          const cityCps = [...cAgg.byCp.entries()]
            .map(([cpId, info]) => {
              const cp = cpById.get(cpId)!;
              return {
                id: cp.id,
                code: cp.code,
                name: cp.name,
                storeCount: info.storeCount,
                districts: [...info.districts.entries()]
                  .map(([district, storeCount]) => ({ district, storeCount }))
                  .sort((a, b) => b.storeCount - a.storeCount),
              };
            })
            .sort((a, b) => b.storeCount - a.storeCount);

          const districts = [...cAgg.byDistrict.entries()]
            .map(([district, dAgg]) => ({
              district,
              storeCount: dAgg.storeCount,
              isOverlapped: dAgg.cpCounts.size > 1,
              collectionPoints: [...dAgg.cpCounts.entries()]
                .map(([cpId, storeCount]) => {
                  const cp = cpById.get(cpId)!;
                  return {
                    id: cp.id,
                    code: cp.code,
                    name: cp.name,
                    storeCount,
                  };
                })
                .sort((a, b) => b.storeCount - a.storeCount),
            }))
            .sort((a, b) => b.storeCount - a.storeCount);

          const isOverlapped = cAgg.city !== UNKNOWN_CITY && cityCps.length > 1;
          return {
            city: cAgg.city,
            province: cAgg.province,
            storeCount: cAgg.storeCount,
            coords,
            isOverlapped,
            collectionPoints: cityCps,
            districts,
          };
        })
        .sort((a, b) => {
          if (a.isOverlapped !== b.isOverlapped) return a.isOverlapped ? -1 : 1;
          if (a.city === UNKNOWN_CITY) return 1;
          if (b.city === UNKNOWN_CITY) return -1;
          return b.storeCount - a.storeCount;
        });

      const cityCoordsLookup = new Map(cities.map((c) => [c.city, c.coords]));
      const cityOverlapLookup = new Map(
        cities.map((c) => [c.city, c.isOverlapped])
      );

      // 构建收集点列表与辐射飞线
      const links: Array<{
        collectionPointId: string;
        collectionPointCode: string;
        collectionPointName: string;
        city: string;
        fromCoords: [number, number];
        toCoords: [number, number];
        storeCount: number;
        isHomeCity: boolean;
        isCityOverlapped: boolean;
        districts: Array<{ district: string; storeCount: number }>;
      }> = [];

      const collectionPointResults = cpResolved.map((cp) => {
        const cpCityMap = cpCitiesMap.get(cp.id) || new Map();
        const coveredCities = [...cpCityMap.entries()]
          .map(([city, info]) => {
            const districts = [...info.districts.entries()]
              .map(([district, storeCount]) => ({ district, storeCount }))
              .sort((a, b) => b.storeCount - a.storeCount);
            const isHomeCity = Boolean(cp.resolvedCity && cp.resolvedCity === city);
            const toCoords = cityCoordsLookup.get(city) || null;
            if (cp.coords && toCoords && city !== UNKNOWN_CITY) {
              links.push({
                collectionPointId: cp.id,
                collectionPointCode: cp.code,
                collectionPointName: cp.name,
                city,
                fromCoords: cp.coords,
                toCoords,
                storeCount: info.storeCount,
                isHomeCity,
                isCityOverlapped: Boolean(cityOverlapLookup.get(city)),
                districts,
              });
            }
            return {
              city,
              province: info.province,
              storeCount: info.storeCount,
              isHomeCity,
              isOverlapped: Boolean(cityOverlapLookup.get(city)),
              districts,
            };
          })
          .sort((a, b) => {
            if (a.isHomeCity !== b.isHomeCity) return a.isHomeCity ? -1 : 1;
            return b.storeCount - a.storeCount;
          });

        const totalStores = coveredCities.reduce((sum, c) => sum + c.storeCount, 0);
        return {
          id: cp.id,
          code: cp.code,
          name: cp.name,
          province: cp.resolvedProvince || cp.province,
          city: cp.resolvedCity,
          status: cp.status,
          coords: cp.coords,
          totalStores,
          coveredCitiesCount: coveredCities.filter((c) => c.city !== UNKNOWN_CITY)
            .length,
          coveredCities,
        };
      });

      // 整理跨收集点重复门店分组
      const duplicateGroups: Array<{
        matchType: 'LICENSE' | 'NAME_ADDRESS';
        key: string;
        collectionPointCount: number;
        storeCount: number;
        items: DupItem[];
      }> = [];
      const affectedStoreIds = new Set<string>();
      const seenDupStorePairs = new Set<string>();
      let byLicenseCount = 0;
      let byNameAddressCount = 0;

      for (const [license, items] of licenseGroups.entries()) {
        const distinctCps = new Set(items.map((i) => i.collectionPointId));
        if (distinctCps.size < 2) continue;
        byLicenseCount++;
        items.forEach((i) => affectedStoreIds.add(i.storeId));
        const pairKey = items
          .map((i) => i.storeId)
          .sort()
          .join(',');
        seenDupStorePairs.add(pairKey);
        duplicateGroups.push({
          matchType: 'LICENSE',
          key: license,
          collectionPointCount: distinctCps.size,
          storeCount: items.length,
          items,
        });
      }

      for (const [naKey, items] of nameAddressGroups.entries()) {
        const distinctCps = new Set(items.map((i) => i.collectionPointId));
        if (distinctCps.size < 2) continue;
        const pairKey = items
          .map((i) => i.storeId)
          .sort()
          .join(',');
        if (seenDupStorePairs.has(pairKey)) continue;
        byNameAddressCount++;
        items.forEach((i) => affectedStoreIds.add(i.storeId));
        duplicateGroups.push({
          matchType: 'NAME_ADDRESS',
          key: naKey.replace('|', ' · '),
          collectionPointCount: distinctCps.size,
          storeCount: items.length,
          items,
        });
      }

      duplicateGroups.sort((a, b) => {
        if (b.collectionPointCount !== a.collectionPointCount) {
          return b.collectionPointCount - a.collectionPointCount;
        }
        return b.storeCount - a.storeCount;
      });

      const realCities = cities.filter((c) => c.city !== UNKNOWN_CITY);
      const overlappedCitiesCount = realCities.filter((c) => c.isOverlapped).length;

      return NextResponse.json({
        summary: {
          collectionPointsCount: cpResolvedMap.size,
          coveredCitiesCount: realCities.length,
          overlappedCitiesCount,
          duplicateGroupsCount: duplicateGroups.length,
          duplicateAffectedStoresCount: affectedStoreIds.size,
          totalActiveStores: stores.length,
          uncategorizedStoresCount,
        },
        collectionPoints: collectionPointResults,
        cities,
        links,
        duplicateStores: {
          totalGroups: duplicateGroups.length,
          totalAffectedStores: affectedStoreIds.size,
          byLicenseCount,
          byNameAddressCount,
          groups: duplicateGroups.slice(0, MAX_DUPLICATE_GROUPS),
        },
      });
    } catch (error) {
      console.error('Get collection point coverage error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}
