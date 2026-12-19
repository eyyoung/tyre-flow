/**
 * 统一阿里云机器翻译服务（服务端专用）
 *
 * 覆盖：
 * - 门店（name / fullAddress / legalPerson）
 * - 车辆司机（driverName）
 * - 收集点（name / companyName / address / city）
 */

import alimt20181012, * as $alimt20181012 from '@alicloud/alimt20181012';
import * as $OpenApi from '@alicloud/openapi-client';
import * as $Util from '@alicloud/tea-util';
import Credential, { Config } from '@alicloud/credentials';
import { Prisma } from '@prisma/client';
import { buildDeduplicatedFullAddress } from './address-utils';
import prisma from './db';

export type TranslationMap = Record<string, string>;

export type TranslateTextResult =
  | { ok: true; text: string }
  | { ok: false; error: string; isApiError: boolean };

export interface StoreTranslationTarget {
  id: string;
  name: string;
  nameTranslations: unknown;
  address: string;
  addressTranslations: unknown;
  legalPerson: string | null;
  legalPersonTranslations: unknown;
  province: string | null;
  city: string | null;
  district: string | null;
}

export interface VehicleTranslationTarget {
  id: string;
  driverName: string | null;
  driverNameTranslations: unknown;
}

export interface CollectionPointTranslationTarget {
  id: string;
  name: string;
  nameTranslations: unknown;
  companyName: string | null;
  companyNameTranslations: unknown;
  address: string;
  addressTranslations: unknown;
  city: string | null;
  cityTranslations: unknown;
}

export function isTranslationConfigured(): boolean {
  return Boolean(
    process.env.ALIBABA_CLOUD_ACCESS_KEY_ID &&
      process.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET
  );
}

export function createAlimtClient(): alimt20181012 {
  const credentialsConfig = new Config({
    type: 'access_key',
    accessKeyId: process.env.ALIBABA_CLOUD_ACCESS_KEY_ID,
    accessKeySecret: process.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET,
  });
  const credential = new Credential(credentialsConfig);
  const config = new $OpenApi.Config({ credential });
  config.endpoint = 'mt.cn-hangzhou.aliyuncs.com';
  return new alimt20181012(config);
}

/** 将 Prisma Json / null / undefined 安全规整为字符串字典 */
export function toTranslationMap(value: unknown): TranslationMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const result: TranslationMap = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim() !== '') {
      result[k] = v;
    }
  }
  return result;
}

/** 检查翻译 JSON 中指定语言是否存在非空译文（正确处理 SQL NULL / Prisma JSON null） */
export function hasLangTranslation(cache: unknown, lang: string): boolean {
  const map = toTranslationMap(cache);
  return typeof map[lang] === 'string' && map[lang].trim() !== '';
}

export function buildStoreFullAddress(store: {
  province: string | null;
  city: string | null;
  district: string | null;
  address: string;
}): string {
  return buildDeduplicatedFullAddress(store);
}

/** 门店是否缺失目标语言翻译（name、fullAddress，以及有值时的 legalPerson） */
export function storeNeedsTranslation(
  store: Pick<
    StoreTranslationTarget,
    | 'name'
    | 'nameTranslations'
    | 'address'
    | 'addressTranslations'
    | 'legalPerson'
    | 'legalPersonTranslations'
    | 'province'
    | 'city'
    | 'district'
  >,
  lang: string
): boolean {
  if (store.name.trim() && !hasLangTranslation(store.nameTranslations, lang)) {
    return true;
  }
  const fullAddress = buildStoreFullAddress(store);
  if (fullAddress.trim() && !hasLangTranslation(store.addressTranslations, lang)) {
    return true;
  }
  if (
    store.legalPerson?.trim() &&
    !hasLangTranslation(store.legalPersonTranslations, lang)
  ) {
    return true;
  }
  return false;
}

/** 车辆司机是否缺失目标语言翻译 */
export function vehicleNeedsTranslation(
  vehicle: Pick<
    VehicleTranslationTarget,
    'driverName' | 'driverNameTranslations'
  >,
  lang: string
): boolean {
  if (!vehicle.driverName?.trim()) return false;
  return !hasLangTranslation(vehicle.driverNameTranslations, lang);
}

/** 收集点是否缺失目标语言翻译（name、有值时的 companyName、address、有值时的 city） */
export function collectionPointNeedsTranslation(
  cp: Pick<
    CollectionPointTranslationTarget,
    | 'name'
    | 'nameTranslations'
    | 'companyName'
    | 'companyNameTranslations'
    | 'address'
    | 'addressTranslations'
    | 'city'
    | 'cityTranslations'
  >,
  lang: string
): boolean {
  if (cp.name.trim() && !hasLangTranslation(cp.nameTranslations, lang)) {
    return true;
  }
  if (
    cp.companyName?.trim() &&
    !hasLangTranslation(cp.companyNameTranslations, lang)
  ) {
    return true;
  }
  if (cp.address.trim() && !hasLangTranslation(cp.addressTranslations, lang)) {
    return true;
  }
  if (cp.city?.trim() && !hasLangTranslation(cp.cityTranslations, lang)) {
    return true;
  }
  return false;
}

/** 调用阿里云机器翻译单个文本 */
export async function translateText(
  client: alimt20181012,
  text: string,
  sourceLanguage = 'zh',
  targetLanguage = 'en'
): Promise<TranslateTextResult> {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: false, error: 'Empty source text', isApiError: false };
  }

  try {
    const request = new $alimt20181012.TranslateGeneralRequest({
      formatType: 'text',
      sourceLanguage,
      targetLanguage,
      sourceText: trimmed,
      scene: 'general',
    });
    const runtime = new $Util.RuntimeOptions({});
    const response = await client.translateGeneralWithOptions(request, runtime);

    if (response.body?.code === 200 && response.body.data?.translated) {
      return { ok: true, text: response.body.data.translated };
    }
    return {
      ok: false,
      error: response.body?.message || `Translation code: ${response.body?.code ?? 'unknown'}`,
      isApiError: true,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Translation request failed',
      isApiError: true,
    };
  }
}

export interface TranslateStoreResult {
  storeId: string;
  success: boolean;
  nameTranslation?: string;
  addressTranslation?: string;
  legalPersonTranslation?: string;
  error?: string;
  isApiError?: boolean;
}

/** 翻译单个门店（默认仅补齐缺失字段；force=true 时全部重翻）并写回 DB */
export async function translateSingleStore(
  client: alimt20181012,
  store: StoreTranslationTarget,
  targetLanguage = 'en',
  force = false
): Promise<TranslateStoreResult> {
  const nameMap = toTranslationMap(store.nameTranslations);
  const addressMap = toTranslationMap(store.addressTranslations);
  const legalPersonMap = toTranslationMap(store.legalPersonTranslations);

  const needName = Boolean(store.name.trim()) && (force || !nameMap[targetLanguage]);
  const fullAddress = buildStoreFullAddress(store);
  const needAddress =
    Boolean(fullAddress.trim()) && (force || !addressMap[targetLanguage]);
  const needLegalPerson =
    Boolean(store.legalPerson?.trim()) && (force || !legalPersonMap[targetLanguage]);

  if (!needName && !needAddress && !needLegalPerson) {
    return {
      storeId: store.id,
      success: true,
      nameTranslation: nameMap[targetLanguage],
      addressTranslation: addressMap[targetLanguage],
      legalPersonTranslation: legalPersonMap[targetLanguage],
    };
  }

  const [nameRes, addressRes, legalRes] = await Promise.all([
    needName
      ? translateText(client, store.name, 'zh', targetLanguage)
      : Promise.resolve(null),
    needAddress
      ? translateText(client, fullAddress, 'zh', targetLanguage)
      : Promise.resolve(null),
    needLegalPerson && store.legalPerson
      ? translateText(client, store.legalPerson, 'zh', targetLanguage)
      : Promise.resolve(null),
  ]);

  const errors: string[] = [];
  let hasApiError = false;
  const updateData: Prisma.StoreUpdateInput = {};

  if (nameRes) {
    if (nameRes.ok) {
      nameMap[targetLanguage] = nameRes.text;
      updateData.nameTranslations = nameMap;
    } else {
      errors.push(`name: ${nameRes.error}`);
      if (nameRes.isApiError) hasApiError = true;
    }
  }
  if (addressRes) {
    if (addressRes.ok) {
      addressMap[targetLanguage] = addressRes.text;
      updateData.addressTranslations = addressMap;
    } else {
      errors.push(`address: ${addressRes.error}`);
      if (addressRes.isApiError) hasApiError = true;
    }
  }
  if (legalRes) {
    if (legalRes.ok) {
      legalPersonMap[targetLanguage] = legalRes.text;
      updateData.legalPersonTranslations = legalPersonMap;
    } else {
      errors.push(`legalPerson: ${legalRes.error}`);
      if (legalRes.isApiError) hasApiError = true;
    }
  }

  if (Object.keys(updateData).length > 0) {
    await prisma.store.update({
      where: { id: store.id },
      data: updateData,
    });
  }

  if (errors.length > 0) {
    return {
      storeId: store.id,
      success: false,
      nameTranslation: nameMap[targetLanguage],
      addressTranslation: addressMap[targetLanguage],
      legalPersonTranslation: legalPersonMap[targetLanguage],
      error: errors.join('; '),
      isApiError: hasApiError,
    };
  }

  return {
    storeId: store.id,
    success: true,
    nameTranslation: nameMap[targetLanguage],
    addressTranslation: addressMap[targetLanguage],
    legalPersonTranslation: legalPersonMap[targetLanguage],
  };
}

export interface TranslateVehicleResult {
  vehicleId: string;
  success: boolean;
  driverNameTranslation?: string;
  error?: string;
  isApiError?: boolean;
}

/** 翻译单个车辆司机姓名并写回 DB */
export async function translateSingleVehicle(
  client: alimt20181012,
  vehicle: VehicleTranslationTarget,
  targetLanguage = 'en',
  force = false
): Promise<TranslateVehicleResult> {
  if (!vehicle.driverName?.trim()) {
    return {
      vehicleId: vehicle.id,
      success: false,
      error: 'No driver name',
      isApiError: false,
    };
  }

  const map = toTranslationMap(vehicle.driverNameTranslations);
  if (!force && map[targetLanguage]) {
    return {
      vehicleId: vehicle.id,
      success: true,
      driverNameTranslation: map[targetLanguage],
    };
  }

  const res = await translateText(client, vehicle.driverName, 'zh', targetLanguage);
  if (!res.ok) {
    return {
      vehicleId: vehicle.id,
      success: false,
      error: res.error,
      isApiError: res.isApiError,
    };
  }

  map[targetLanguage] = res.text;
  await prisma.vehicle.update({
    where: { id: vehicle.id },
    data: { driverNameTranslations: map },
  });

  return {
    vehicleId: vehicle.id,
    success: true,
    driverNameTranslation: res.text,
  };
}

/** 立即翻译单个收集点（name / companyName / address / city）并写回 DB */
export async function translateCollectionPointNow(
  collectionPointId: string,
  targetLanguage = 'en',
  force = false
) {
  if (!isTranslationConfigured()) {
    throw new Error('Alibaba Cloud credentials not configured');
  }

  const cp = await prisma.collectionPoint.findUnique({
    where: { id: collectionPointId },
  });
  if (!cp) {
    return null;
  }

  const nameMap = toTranslationMap(cp.nameTranslations);
  const companyNameMap = toTranslationMap(cp.companyNameTranslations);
  const addressMap = toTranslationMap(cp.addressTranslations);
  const cityMap = toTranslationMap(cp.cityTranslations);

  const needName = Boolean(cp.name.trim()) && (force || !nameMap[targetLanguage]);
  const needCompanyName =
    Boolean(cp.companyName?.trim()) && (force || !companyNameMap[targetLanguage]);
  const needAddress =
    Boolean(cp.address.trim()) && (force || !addressMap[targetLanguage]);
  const needCity = Boolean(cp.city?.trim()) && (force || !cityMap[targetLanguage]);

  if (!needName && !needCompanyName && !needAddress && !needCity) {
    return {
      collectionPoint: cp,
      translatedFields: [] as string[],
      errors: [] as string[],
    };
  }

  const client = createAlimtClient();
  const [nameRes, companyRes, addressRes, cityRes] = await Promise.all([
    needName
      ? translateText(client, cp.name, 'zh', targetLanguage)
      : Promise.resolve(null),
    needCompanyName && cp.companyName
      ? translateText(client, cp.companyName, 'zh', targetLanguage)
      : Promise.resolve(null),
    needAddress
      ? translateText(client, cp.address, 'zh', targetLanguage)
      : Promise.resolve(null),
    needCity && cp.city
      ? translateText(client, cp.city, 'zh', targetLanguage)
      : Promise.resolve(null),
  ]);

  const updateData: Prisma.CollectionPointUpdateInput = {};
  const translatedFields: string[] = [];
  const errors: string[] = [];

  if (nameRes) {
    if (nameRes.ok) {
      nameMap[targetLanguage] = nameRes.text;
      updateData.nameTranslations = nameMap;
      translatedFields.push('name');
    } else {
      errors.push(`name: ${nameRes.error}`);
    }
  }
  if (companyRes) {
    if (companyRes.ok) {
      companyNameMap[targetLanguage] = companyRes.text;
      updateData.companyNameTranslations = companyNameMap;
      translatedFields.push('companyName');
    } else {
      errors.push(`companyName: ${companyRes.error}`);
    }
  }
  if (addressRes) {
    if (addressRes.ok) {
      addressMap[targetLanguage] = addressRes.text;
      updateData.addressTranslations = addressMap;
      translatedFields.push('address');
    } else {
      errors.push(`address: ${addressRes.error}`);
    }
  }
  if (cityRes) {
    if (cityRes.ok) {
      cityMap[targetLanguage] = cityRes.text;
      updateData.cityTranslations = cityMap;
      translatedFields.push('city');
    } else {
      errors.push(`city: ${cityRes.error}`);
    }
  }

  if (Object.keys(updateData).length > 0) {
    updateData.translatedAt = new Date();
  }

  const updated =
    Object.keys(updateData).length > 0
      ? await prisma.collectionPoint.update({
          where: { id: collectionPointId },
          data: updateData,
        })
      : cp;

  return { collectionPoint: updated, translatedFields, errors };
}
