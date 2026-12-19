import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import { checkCityConsistency } from '@/lib/store-city-check';
import {
  cleanCompanyName,
  isInactiveBusinessStatus,
  isTireRelatedName,
} from '@/lib/store-import-constants';
import {
  cleanupAddressFields,
  mergePhones,
  normalizeCellValue,
  parseCoordinate,
  parseEstimatedTime,
} from '@/lib/store-import-parser';
import { getStoreImportCleaningConfig } from '@/lib/store-import-service';

interface ImportStoreOld {
  name: string;
  businessStatus: string;
  legalPerson: string | null;
  contactPhone: string | null;
  businessLicense: string | null;
  address: string;
  province: string | null;
  city: string | null;
  district: string | null;
  longitude?: string | number | null;
  latitude?: string | number | null;
  estimatedTravelMinutes?: string | number | null;
}

interface ImportStoreNew {
  序号?: string | number;
  自我声明签署情况?: string;
  企业名称: string;
  登记状态?: string;
  经营状态?: string;
  来源分类?: string;
  统一社会信用代码?: string;
  所属省份?: string;
  所属城市?: string;
  所属区县?: string;
  法定代表人?: string;
  注册地址?: string;
  企业地址?: string;
  经度?: string | number;
  纬度?: string | number;
  邮政编码?: string;
  电话?: string;
  更多电话?: string;
  预估行程?: string | number;
  '预估行程(分钟)'?: string | number;
}

interface ImportStore {
  name: string;
  businessStatus: string;
  legalPerson: string | null;
  contactPhone: string | null;
  businessLicense: string | null;
  address: string;
  province: string | null;
  city: string | null;
  district: string | null;
  longitude: number | null;
  latitude: number | null;
  estimatedTravelMinutes: number | null;
}

function normalizeStoreData(
  store: ImportStoreOld | ImportStoreNew
): ImportStore {
  if ('企业名称' in store || '注册地址' in store || '企业地址' in store) {
    const newStore = store as ImportStoreNew;
    return {
      name: cleanCompanyName(normalizeCellValue(newStore.企业名称)),
      businessStatus: normalizeCellValue(
        newStore.登记状态 || newStore.经营状态 || ''
      ),
      legalPerson: normalizeCellValue(newStore.法定代表人) || null,
      contactPhone: mergePhones(newStore.电话 || '', newStore.更多电话 || ''),
      businessLicense: normalizeCellValue(newStore.统一社会信用代码) || null,
      address: normalizeCellValue(newStore.企业地址 || newStore.注册地址),
      province: normalizeCellValue(newStore.所属省份) || null,
      city: normalizeCellValue(newStore.所属城市) || null,
      district: normalizeCellValue(newStore.所属区县) || null,
      longitude: parseCoordinate(newStore.经度),
      latitude: parseCoordinate(newStore.纬度),
      estimatedTravelMinutes: parseEstimatedTime(
        newStore.预估行程 || newStore['预估行程(分钟)']
      ),
    };
  }

  const oldStore = store as ImportStoreOld;
  return {
    name: cleanCompanyName(normalizeCellValue(oldStore.name)),
    businessStatus: normalizeCellValue(oldStore.businessStatus),
    legalPerson: normalizeCellValue(oldStore.legalPerson) || null,
    contactPhone: mergePhones(oldStore.contactPhone || '', ''),
    businessLicense: normalizeCellValue(oldStore.businessLicense) || null,
    address: normalizeCellValue(oldStore.address),
    province: normalizeCellValue(oldStore.province) || null,
    city: normalizeCellValue(oldStore.city) || null,
    district: normalizeCellValue(oldStore.district) || null,
    longitude: parseCoordinate(oldStore.longitude),
    latitude: parseCoordinate(oldStore.latitude),
    estimatedTravelMinutes: parseEstimatedTime(oldStore.estimatedTravelMinutes),
  };
}

function generateStoreCode(collectionPointCode: string, index: number): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const indexStr = index.toString().padStart(4, '0');
  return `${collectionPointCode}-IMP${timestamp}${indexStr}`;
}

// 批量导入门店（向后兼容 JSON 接口，管理员专用）
export async function POST(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async (ctx) => {
    try {
      const body = await request.json();
      const {
        collectionPointId,
        stores: rawStores,
        forceCityMismatch = false,
        enableKeywordFilter = true,
      } = body as {
        collectionPointId: string;
        stores: (ImportStoreOld | ImportStoreNew)[];
        forceCityMismatch?: boolean;
        enableKeywordFilter?: boolean;
      };

      if (!collectionPointId) {
        return NextResponse.json(
          { message: 'Collection point ID is required' },
          { status: 400 }
        );
      }

      const collectionPoint = await ctx.prisma.collectionPoint.findUnique({
        where: { id: collectionPointId },
      });

      if (!collectionPoint) {
        return NextResponse.json(
          { message: 'Collection point not found' },
          { status: 400 }
        );
      }

      if (!rawStores || !Array.isArray(rawStores) || rawStores.length === 0) {
        return NextResponse.json(
          { message: 'No stores data provided' },
          { status: 400 }
        );
      }

      const config = await getStoreImportCleaningConfig();
      const normalizedStores: ImportStore[] = rawStores.map(normalizeStoreData);

      // 非在业直接剔除
      const activeStores = normalizedStores.filter(
        (s) => !isInactiveBusinessStatus(s.businessStatus)
      );
      const filteredInactiveStatus = normalizedStores.length - activeStores.length;

      // 名称长度过滤
      const storesAfterLengthFilter = activeStores.filter(
        (s) => s.name.length >= config.minNameLength
      );
      const filteredByNameLength =
        activeStores.length - storesAfterLengthFilter.length;

      // 关键词过滤
      const stores = enableKeywordFilter
        ? storesAfterLengthFilter.filter((s) =>
            isTireRelatedName(
              s.name,
              config.whitelistKeywords,
              config.blacklistKeywords
            )
          )
        : storesAfterLengthFilter;
      const filteredByKeyword = storesAfterLengthFilter.length - stores.length;

      if (stores.length === 0) {
        const parts = [];
        if (filteredInactiveStatus > 0)
          parts.push(`${filteredInactiveStatus} inactive`);
        if (filteredByNameLength > 0)
          parts.push(`${filteredByNameLength} short names`);
        if (filteredByKeyword > 0)
          parts.push(`${filteredByKeyword} unrelated to tire business`);
        return NextResponse.json(
          {
            message:
              parts.length > 0
                ? `All stores were filtered out: ${parts.join(', ')}`
                : 'No stores data provided',
            filteredInactiveStatus,
            filteredByLength: filteredByNameLength,
            filteredByKeyword,
          },
          { status: 400 }
        );
      }

      // 城市一致性校验（在清理冗余省市区之前执行）
      const cityCheck = checkCityConsistency(stores, collectionPoint.city);
      if (cityCheck.blocked && !forceCityMismatch) {
        return NextResponse.json(
          {
            code: 'CITY_MISMATCH',
            message: `${cityCheck.mismatch} of ${cityCheck.total} stores do not belong to ${collectionPoint.city}; confirm the target collection point`,
            collectionPointCity: collectionPoint.city,
            mismatchCount: cityCheck.mismatch,
            total: cityCheck.total,
          },
          { status: 400 }
        );
      }

      // 收集点内三重去重
      const licenses = stores
        .filter((s) => s.businessLicense)
        .map((s) => s.businessLicense!);
      const existingLicenses = licenses.length
        ? await ctx.prisma.store.findMany({
            where: {
              collectionPointId,
              businessLicense: { in: licenses },
            },
            select: { businessLicense: true },
          })
        : [];
      const existingLicenseSet = new Set(
        existingLicenses.map(
          (s: (typeof existingLicenses)[number]) => s.businessLicense
        )
      );

      const existingStores = await ctx.prisma.store.findMany({
        where: {
          collectionPointId,
          OR: stores.map((s) => ({
            name: s.name,
            address: s.address,
          })),
        },
        select: { name: true, address: true },
      });
      const existingStoreSet = new Set(
        existingStores.map(
          (s: (typeof existingStores)[number]) => `${s.name}|${s.address}`
        )
      );

      const legalPhoneCandidates = stores.filter(
        (s) => s.legalPerson && s.contactPhone
      );
      const existingLegalPersonPhones = legalPhoneCandidates.length
        ? await ctx.prisma.store.findMany({
            where: {
              collectionPointId,
              OR: legalPhoneCandidates.map((s) => ({
                legalPerson: s.legalPerson!,
                contactPhone: s.contactPhone!,
              })),
            },
            select: { legalPerson: true, contactPhone: true },
          })
        : [];
      const existingLegalPersonPhoneSet = new Set(
        existingLegalPersonPhones
          .filter(
            (s: (typeof existingLegalPersonPhones)[number]) =>
              s.legalPerson && s.contactPhone
          )
          .map(
            (s: (typeof existingLegalPersonPhones)[number]) =>
              `${s.legalPerson}|${s.contactPhone}`
          )
      );

      let success = 0;
      let failed = 0;
      let skipped = 0;
      const errors: string[] = [];

      const storesToCreate: Array<{
        code: string;
        name: string;
        businessLicense: string | null;
        legalPerson: string | null;
        address: string;
        province: string | null;
        city: string | null;
        district: string | null;
        longitude: number | null;
        latitude: number | null;
        contactPhone: string | null;
        estimatedTravelMinutes: number;
        status: 'ACTIVE';
        collectionPointId: string;
        isVirtual: boolean;
      }> = [];

      for (let i = 0; i < stores.length; i++) {
        const rawStore = stores[i];
        if (!rawStore.name || !rawStore.address) {
          errors.push(`Row ${i + 1}: Missing name or address`);
          failed++;
          continue;
        }

        if (
          rawStore.businessLicense &&
          existingLicenseSet.has(rawStore.businessLicense)
        ) {
          skipped++;
          continue;
        }

        const storeKey = `${rawStore.name}|${rawStore.address}`;
        if (existingStoreSet.has(storeKey)) {
          skipped++;
          continue;
        }

        const legalPersonPhoneKey =
          rawStore.legalPerson && rawStore.contactPhone
            ? `${rawStore.legalPerson}|${rawStore.contactPhone}`
            : null;
        if (
          legalPersonPhoneKey &&
          existingLegalPersonPhoneSet.has(legalPersonPhoneKey)
        ) {
          skipped++;
          continue;
        }

        if (rawStore.businessLicense) {
          existingLicenseSet.add(rawStore.businessLicense);
        }
        existingStoreSet.add(storeKey);
        if (legalPersonPhoneKey) {
          existingLegalPersonPhoneSet.add(legalPersonPhoneKey);
        }

        const cleaned = cleanupAddressFields(rawStore);
        storesToCreate.push({
          code: generateStoreCode(collectionPoint.code, storesToCreate.length),
          name: cleaned.name,
          businessLicense: cleaned.businessLicense || null,
          legalPerson: cleaned.legalPerson || null,
          address: cleaned.address,
          province: cleaned.province || null,
          city: cleaned.city || null,
          district: cleaned.district || null,
          longitude: cleaned.longitude,
          latitude: cleaned.latitude,
          contactPhone: cleaned.contactPhone || null,
          estimatedTravelMinutes: cleaned.estimatedTravelMinutes ?? 0,
          status: 'ACTIVE',
          collectionPointId,
          isVirtual: false,
        });
      }

      if (storesToCreate.length > 0) {
        try {
          const created = await ctx.prisma.store.createMany({
            data: storesToCreate,
            skipDuplicates: true,
          });
          success = created.count;
          skipped += Math.max(0, storesToCreate.length - created.count);
        } catch (error) {
          console.error('Batch create stores error:', error);
          failed = storesToCreate.length;
          errors.push('Batch create failed, please try again');
        }
      }

      return NextResponse.json({
        success,
        failed,
        skipped,
        filteredInactiveStatus,
        filteredByLength: filteredByNameLength,
        filteredByKeyword,
        errors,
        message: `Successfully imported ${success} stores`,
      });
    } catch (error) {
      console.error('Import stores error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}
