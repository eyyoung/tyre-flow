/**
 * 门店导入清洗与两步式暂存服务（服务端专用）
 *
 * preview 与 commit 都在 tyre-flow-web 进程内执行，可通过 os.tmpdir() 共享暂存文件；
 * 与 tyre-flow-worker 进程之间仅通过 PostgreSQL 交互。
 *
 * 去重策略：全局跨收集点三重去重（信用代码、名称|地址、法人|电话），
 * 防止不同收集点之间录入重复门店；预览时同步检查目标城市是否已被其他收集点覆盖。
 */

import crypto from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import prisma from './db';
import {
  DEFAULT_STORE_IMPORT_BLACKLIST_KEYWORDS,
  DEFAULT_STORE_IMPORT_MIN_NAME_LENGTH,
  DEFAULT_STORE_IMPORT_WHITELIST_KEYWORDS,
  STORE_IMPORT_CONFIG_KEYS,
  isInactiveBusinessStatus,
  isTireRelatedName,
  parseKeywordList,
} from './store-import-constants';
import {
  extractStoreCandidates,
  parseTabularFile,
  type ParsedStoreCandidate,
} from './store-import-parser';
import { checkCityConsistency, rowMentionsCity } from './store-city-check';
import { resolveStoreRegion } from './china-regions';
import { enqueueBackgroundJob } from './background-jobs';
import { hasCoords } from './geo-bounds';

const STAGING_TTL_MS = 30 * 60 * 1000;
const UUID_RE = /^[0-9a-f-]{36}$/;

function getStagingDir(): string {
  return (
    process.env.STORE_IMPORT_STAGING_DIR ||
    path.join(os.tmpdir(), 'tyre-flow-import-staging')
  );
}

export interface StoreImportCleaningConfig {
  minNameLength: number;
  whitelistKeywords: string[];
  blacklistKeywords: string[];
}

export interface OtherCpConflict {
  collectionPointId: string;
  code: string;
  name: string;
  count: number;
  samples: string[];
}

export interface CityConflictItem {
  city: string;
  province: string | null;
  importingCount: number;
  existingCollectionPoints: Array<{
    id: string;
    code: string;
    name: string;
    storeCount: number;
    districts: string[];
  }>;
}

/** 读取系统配置中的门店清洗参数（未配置时回退默认值） */
export async function getStoreImportCleaningConfig(): Promise<StoreImportCleaningConfig> {
  const keys = Object.values(STORE_IMPORT_CONFIG_KEYS);
  const rows = await prisma.systemConfig.findMany({
    where: { key: { in: keys } },
  });
  const map = new Map(rows.map((r) => [r.key, r.value]));

  const minLenRaw = map.get(STORE_IMPORT_CONFIG_KEYS.MIN_NAME_LENGTH);
  const parsedMinLen = minLenRaw ? parseInt(minLenRaw, 10) : NaN;
  const minNameLength =
    Number.isFinite(parsedMinLen) && parsedMinLen >= 1 && parsedMinLen <= 50
      ? parsedMinLen
      : DEFAULT_STORE_IMPORT_MIN_NAME_LENGTH;

  const whitelistRaw = map.get(STORE_IMPORT_CONFIG_KEYS.WHITELIST_KEYWORDS);
  const whitelistKeywords =
    whitelistRaw !== undefined
      ? parseKeywordList(whitelistRaw)
      : [...DEFAULT_STORE_IMPORT_WHITELIST_KEYWORDS];

  const blacklistRaw = map.get(STORE_IMPORT_CONFIG_KEYS.BLACKLIST_KEYWORDS);
  const blacklistKeywords =
    blacklistRaw !== undefined
      ? parseKeywordList(blacklistRaw)
      : [...DEFAULT_STORE_IMPORT_BLACKLIST_KEYWORDS];

  return { minNameLength, whitelistKeywords, blacklistKeywords };
}

interface ExistingStoreOwner {
  id: string;
  code: string;
  name: string;
}

interface GlobalExistingStoreKeys {
  licenseMap: Map<string, ExistingStoreOwner>;
  nameAddressMap: Map<string, ExistingStoreOwner>;
  legalPhoneMap: Map<string, ExistingStoreOwner>;
}

/** 全局跨收集点查重键加载（信用代码、名称|地址、法人|电话） */
async function loadGlobalExistingStoreKeys(
  candidates: ParsedStoreCandidate[]
): Promise<GlobalExistingStoreKeys> {
  const licenses = candidates
    .map((s) => s.businessLicense)
    .filter((v): v is string => Boolean(v));
  const nameAddressPairs = candidates.map((s) => ({
    name: s.name,
    address: s.address,
  }));
  const legalPhonePairs = candidates
    .filter((s) => s.legalPerson && s.contactPhone)
    .map((s) => ({
      legalPerson: s.legalPerson!,
      contactPhone: s.contactPhone!,
    }));

  const [existingLicenses, existingStores, existingLegalPhones] = await Promise.all([
    licenses.length > 0
      ? prisma.store.findMany({
          where: {
            businessLicense: { in: [...new Set(licenses)] },
          },
          select: {
            businessLicense: true,
            collectionPoint: { select: { id: true, code: true, name: true } },
          },
        })
      : Promise.resolve([]),
    nameAddressPairs.length > 0
      ? prisma.store.findMany({
          where: { OR: nameAddressPairs },
          select: {
            name: true,
            address: true,
            collectionPoint: { select: { id: true, code: true, name: true } },
          },
        })
      : Promise.resolve([]),
    legalPhonePairs.length > 0
      ? prisma.store.findMany({
          where: { OR: legalPhonePairs },
          select: {
            legalPerson: true,
            contactPhone: true,
            collectionPoint: { select: { id: true, code: true, name: true } },
          },
        })
      : Promise.resolve([]),
  ]);

  const licenseMap = new Map<string, ExistingStoreOwner>();
  for (const row of existingLicenses) {
    if (row.businessLicense && !licenseMap.has(row.businessLicense)) {
      licenseMap.set(row.businessLicense, row.collectionPoint);
    }
  }

  const nameAddressMap = new Map<string, ExistingStoreOwner>();
  for (const row of existingStores) {
    const key = `${row.name}|${row.address}`;
    if (!nameAddressMap.has(key)) {
      nameAddressMap.set(key, row.collectionPoint);
    }
  }

  const legalPhoneMap = new Map<string, ExistingStoreOwner>();
  for (const row of existingLegalPhones) {
    if (row.legalPerson && row.contactPhone) {
      const key = `${row.legalPerson}|${row.contactPhone}`;
      if (!legalPhoneMap.has(key)) {
        legalPhoneMap.set(key, row.collectionPoint);
      }
    }
  }

  return { licenseMap, nameAddressMap, legalPhoneMap };
}

function deduplicateAgainstGlobalDb(
  cleanedBatch: ParsedStoreCandidate[],
  targetCollectionPointId: string,
  dbKeys: GlobalExistingStoreKeys
): {
  ready: ParsedStoreCandidate[];
  dedupInCurrentCp: number;
  dedupInOtherCp: number;
  dedupInDb: number;
  otherCpConflicts: OtherCpConflict[];
} {
  const ready: ParsedStoreCandidate[] = [];
  let dedupInCurrentCp = 0;
  let dedupInOtherCp = 0;
  const conflictMap = new Map<string, OtherCpConflict>();

  for (const s of cleanedBatch) {
    const owner =
      (s.businessLicense ? dbKeys.licenseMap.get(s.businessLicense) : undefined) ||
      dbKeys.nameAddressMap.get(`${s.name}|${s.address}`) ||
      (s.legalPerson && s.contactPhone
        ? dbKeys.legalPhoneMap.get(`${s.legalPerson}|${s.contactPhone}`)
        : undefined);

    if (!owner) {
      ready.push(s);
      continue;
    }

    if (owner.id === targetCollectionPointId) {
      dedupInCurrentCp++;
    } else {
      dedupInOtherCp++;
      let entry = conflictMap.get(owner.id);
      if (!entry) {
        entry = {
          collectionPointId: owner.id,
          code: owner.code,
          name: owner.name,
          count: 0,
          samples: [],
        };
        conflictMap.set(owner.id, entry);
      }
      entry.count++;
      if (entry.samples.length < 3 && !entry.samples.includes(s.name)) {
        entry.samples.push(s.name);
      }
    }
  }

  const otherCpConflicts = [...conflictMap.values()].sort(
    (a, b) => b.count - a.count
  );

  return {
    ready,
    dedupInCurrentCp,
    dedupInOtherCp,
    dedupInDb: dedupInCurrentCp + dedupInOtherCp,
    otherCpConflicts,
  };
}

/** 检测待导入城市是否已被其他收集点覆盖（含门店数与区/县明细） */
async function detectCityConflicts(
  readyStores: ParsedStoreCandidate[],
  targetCollectionPointId: string
): Promise<CityConflictItem[]> {
  if (readyStores.length === 0) return [];

  const importingCities = new Map<
    string,
    { province: string | null; count: number }
  >();
  for (const s of readyStores) {
    const region = resolveStoreRegion(s);
    if (!region.city) continue;
    const prev = importingCities.get(region.city);
    if (prev) {
      prev.count++;
      if (!prev.province && region.province) prev.province = region.province;
    } else {
      importingCities.set(region.city, {
        province: region.province,
        count: 1,
      });
    }
  }
  if (importingCities.size === 0) return [];

  const otherStores = await prisma.store.findMany({
    where: {
      collectionPointId: { not: targetCollectionPointId },
      isVirtual: false,
      status: 'ACTIVE',
    },
    select: {
      collectionPointId: true,
      province: true,
      city: true,
      district: true,
      address: true,
      collectionPoint: {
        select: { id: true, code: true, name: true },
      },
    },
  });

  const existingByCity = new Map<
    string,
    Map<
      string,
      {
        id: string;
        code: string;
        name: string;
        storeCount: number;
        districts: Set<string>;
      }
    >
  >();

  for (const st of otherStores) {
    const region = resolveStoreRegion(st);
    if (!region.city || !importingCities.has(region.city)) continue;

    let cpMap = existingByCity.get(region.city);
    if (!cpMap) {
      cpMap = new Map();
      existingByCity.set(region.city, cpMap);
    }
    let cpEntry = cpMap.get(st.collectionPoint.id);
    if (!cpEntry) {
      cpEntry = {
        id: st.collectionPoint.id,
        code: st.collectionPoint.code,
        name: st.collectionPoint.name,
        storeCount: 0,
        districts: new Set<string>(),
      };
      cpMap.set(st.collectionPoint.id, cpEntry);
    }
    cpEntry.storeCount++;
    if (region.district) {
      cpEntry.districts.add(region.district);
    }
  }

  const conflicts: CityConflictItem[] = [];
  for (const [city, info] of importingCities.entries()) {
    const cpMap = existingByCity.get(city);
    if (!cpMap || cpMap.size === 0) continue;
    conflicts.push({
      city,
      province: info.province,
      importingCount: info.count,
      existingCollectionPoints: [...cpMap.values()]
        .map((c) => ({
          id: c.id,
          code: c.code,
          name: c.name,
          storeCount: c.storeCount,
          districts: [...c.districts].sort((a, b) => a.localeCompare(b, 'zh-CN')),
        }))
        .sort((a, b) => b.storeCount - a.storeCount),
    });
  }

  return conflicts.sort((a, b) => b.importingCount - a.importingCount);
}

async function cleanupExpiredStagingFiles(): Promise<void> {
  const dir = getStagingDir();
  try {
    const entries = await fs.readdir(dir);
    const now = Date.now();
    await Promise.all(
      entries
        .filter((f) => f.endsWith('.json'))
        .map(async (f) => {
          const full = path.join(dir, f);
          try {
            const stat = await fs.stat(full);
            if (now - stat.mtimeMs > STAGING_TTL_MS) {
              await fs.unlink(full);
            }
          } catch {
            // 忽略并发清理错误
          }
        })
    );
  } catch {
    // 目录尚未创建时忽略
  }
}

interface StagingPayload {
  createdAt: number;
  collectionPointId: string;
  enableKeywordFilter: boolean;
  dedupInBatch: number;
  cleanedBatchStores: ParsedStoreCandidate[];
}

export interface UploadedImportFile {
  name: string;
  buffer: Buffer;
}

export async function previewStoreImport(params: {
  collectionPointId: string;
  files: UploadedImportFile[];
  enableKeywordFilter: boolean;
}) {
  const { collectionPointId, files, enableKeywordFilter } = params;

  const cp = await prisma.collectionPoint.findUnique({
    where: { id: collectionPointId },
  });
  if (!cp) {
    throw new Error('Collection point not found');
  }

  await cleanupExpiredStagingFiles();

  const config = await getStoreImportCleaningConfig();
  const fileSummaries: Array<{
    fileName: string;
    detectedFormat: 'xlsx' | 'xls' | 'csv';
    encoding?: 'utf-8' | 'gb18030';
    headerRowNumber: number;
    rawRows: number;
    matchedFields: string[];
  }> = [];

  const allCandidates: ParsedStoreCandidate[] = [];
  let totalRawRows = 0;

  for (const file of files) {
    const parsed = await parseTabularFile(file.name, file.buffer);
    const extracted = extractStoreCandidates(parsed);
    totalRawRows += extracted.rawDataRowCount;
    allCandidates.push(...extracted.candidates);
    fileSummaries.push({
      fileName: file.name,
      detectedFormat: parsed.detectedFormat,
      encoding: parsed.encoding,
      headerRowNumber: extracted.headerRowNumber,
      rawRows: extracted.rawDataRowCount,
      matchedFields: extracted.matchedFields,
    });
  }

  let filteredEmptyName = 0;
  let filteredInactiveStatus = 0;
  let filteredShortName = 0;
  let filteredByKeyword = 0;
  let filteredMissingAddress = 0;
  let dedupInBatch = 0;

  const batchLicenseSet = new Set<string>();
  const batchNameAddressSet = new Set<string>();
  const batchLegalPhoneSet = new Set<string>();
  const cleanedBatchStores: ParsedStoreCandidate[] = [];

  for (const s of allCandidates) {
    if (!s.name) {
      filteredEmptyName++;
      continue;
    }
    if (isInactiveBusinessStatus(s.businessStatus)) {
      filteredInactiveStatus++;
      continue;
    }
    if (s.name.length < config.minNameLength) {
      filteredShortName++;
      continue;
    }
    if (
      enableKeywordFilter &&
      !isTireRelatedName(s.name, config.whitelistKeywords, config.blacklistKeywords)
    ) {
      filteredByKeyword++;
      continue;
    }
    if (!s.address) {
      filteredMissingAddress++;
      continue;
    }

    // 跨文件 & 批内三重去重
    if (s.businessLicense && batchLicenseSet.has(s.businessLicense)) {
      dedupInBatch++;
      continue;
    }
    const nameAddressKey = `${s.name}|${s.address}`;
    if (batchNameAddressSet.has(nameAddressKey)) {
      dedupInBatch++;
      continue;
    }
    const legalPhoneKey =
      s.legalPerson && s.contactPhone
        ? `${s.legalPerson}|${s.contactPhone}`
        : null;
    if (legalPhoneKey && batchLegalPhoneSet.has(legalPhoneKey)) {
      dedupInBatch++;
      continue;
    }

    if (s.businessLicense) batchLicenseSet.add(s.businessLicense);
    batchNameAddressSet.add(nameAddressKey);
    if (legalPhoneKey) batchLegalPhoneSet.add(legalPhoneKey);

    cleanedBatchStores.push(s);
  }

  // 全局跨收集点去重与城市占用检查
  const dbKeys = await loadGlobalExistingStoreKeys(cleanedBatchStores);
  const {
    ready: readyStores,
    dedupInCurrentCp,
    dedupInOtherCp,
    dedupInDb,
    otherCpConflicts,
  } = deduplicateAgainstGlobalDb(cleanedBatchStores, collectionPointId, dbKeys);

  const cityConflicts = await detectCityConflicts(readyStores, collectionPointId);

  const cityCheck = checkCityConsistency(readyStores, cp.city);
  const cityMismatchSamples =
    cityCheck.checked && cityCheck.mismatch > 0
      ? readyStores
          .filter((s) => !rowMentionsCity(s, cityCheck.cityCore))
          .slice(0, 5)
          .map((s) => s.name)
      : [];

  const withCoordsCount = readyStores.filter((s) =>
    hasCoords(s.longitude, s.latitude)
  ).length;
  const needGeocodeCount = readyStores.length - withCoordsCount;

  // 暂存未做 DB 去重的清洗后候选列表，便于步骤 2 切换目标收集点时重新校验
  const previewToken = crypto.randomUUID();
  const dir = getStagingDir();
  await fs.mkdir(dir, { recursive: true });
  const stagingPayload: StagingPayload = {
    createdAt: Date.now(),
    collectionPointId,
    enableKeywordFilter,
    dedupInBatch,
    cleanedBatchStores,
  };
  await fs.writeFile(
    path.join(dir, `${previewToken}.json`),
    JSON.stringify(stagingPayload),
    'utf-8'
  );

  return {
    previewToken,
    summary: {
      totalRawRows,
      filteredEmptyName,
      filteredInactiveStatus,
      filteredShortName,
      filteredByKeyword,
      filteredMissingAddress,
      dedupInBatch,
      dedupInCurrentCp,
      dedupInOtherCp,
      dedupInDb,
      readyCount: readyStores.length,
      withCoordsCount,
      needGeocodeCount,
    },
    otherCpConflicts,
    cityConflicts,
    cityCheck,
    cityMismatchSamples,
    configUsed: {
      enableKeywordFilter,
      minNameLength: config.minNameLength,
      whitelistCount: config.whitelistKeywords.length,
      blacklistCount: config.blacklistKeywords.length,
    },
    fileSummaries,
    previewRows: readyStores.slice(0, 200),
    totalReadyCount: readyStores.length,
  };
}

function generateStoreCode(collectionPointCode: string, index: number): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const indexStr = index.toString().padStart(4, '0');
  return `${collectionPointCode}-IMP${timestamp}${indexStr}`;
}

export class StagingExpiredError extends Error {
  constructor(message = '预览会话已过期，请重新上传文件') {
    super(message);
    this.name = 'StagingExpiredError';
  }
}

export async function commitStoreImport(params: {
  previewToken: string;
  collectionPointId: string;
  forceCityMismatch?: boolean;
  autoStartJobs?: boolean;
  requestedById?: string | null;
}) {
  const {
    previewToken,
    collectionPointId,
    forceCityMismatch = false,
    autoStartJobs = true,
    requestedById = null,
  } = params;

  if (!UUID_RE.test(previewToken)) {
    throw new StagingExpiredError('无效的预览凭证，请重新上传文件');
  }

  const filePath = path.join(getStagingDir(), `${previewToken}.json`);
  let payload: StagingPayload;
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    payload = JSON.parse(raw) as StagingPayload;
  } catch {
    throw new StagingExpiredError();
  }

  if (Date.now() - payload.createdAt > STAGING_TTL_MS) {
    await fs.unlink(filePath).catch(() => {});
    throw new StagingExpiredError();
  }

  const cp = await prisma.collectionPoint.findUnique({
    where: { id: collectionPointId },
  });
  if (!cp) {
    throw new Error('Collection point not found');
  }

  // 针对最终目标收集点重新做全局跨收集点去重与城市一致性校验
  const dbKeys = await loadGlobalExistingStoreKeys(payload.cleanedBatchStores);
  const {
    ready: readyStores,
    dedupInCurrentCp,
    dedupInOtherCp,
    dedupInDb,
  } = deduplicateAgainstGlobalDb(
    payload.cleanedBatchStores,
    collectionPointId,
    dbKeys
  );

  const cityCheck = checkCityConsistency(readyStores, cp.city);
  if (cityCheck.blocked && !forceCityMismatch) {
    return {
      blockedByCity: true as const,
      collectionPointCity: cp.city,
      mismatchCount: cityCheck.mismatch,
      total: cityCheck.total,
    };
  }

  const storesToCreate = readyStores.map((s, idx) => {
    // 保留并补全规范的省市区字段；拼接完整地址统一由 buildDeduplicatedFullAddress 防重
    const region = resolveStoreRegion(s);
    return {
      code: generateStoreCode(cp.code, idx),
      name: s.name,
      businessLicense: s.businessLicense || null,
      legalPerson: s.legalPerson || null,
      address: s.address,
      province: region.province,
      city: region.city,
      district: region.district,
      longitude: s.longitude,
      latitude: s.latitude,
      contactPhone: s.contactPhone || null,
      estimatedTravelMinutes: s.estimatedTravelMinutes ?? 0,
      status: 'ACTIVE' as const,
      collectionPointId,
      isVirtual: false,
    };
  });

  let success = 0;
  let failed = 0;
  const errors: string[] = [];

  if (storesToCreate.length > 0) {
    try {
      const created = await prisma.store.createMany({
        data: storesToCreate,
        skipDuplicates: true,
      });
      success = created.count;
    } catch (error) {
      console.error('Commit store import error:', error);
      failed = storesToCreate.length;
      errors.push('Batch create failed, please try again');
    }
  }

  const skipped =
    payload.dedupInBatch +
    dedupInDb +
    (failed === 0 ? Math.max(0, storesToCreate.length - success) : 0);

  // 成功或出错完成落库尝试后清理暂存文件
  await fs.unlink(filePath).catch(() => {});

  let geocodeJob = null;
  let translateJob = null;

  if (autoStartJobs && failed === 0) {
    const [geoRes, transRes] = await Promise.all([
      enqueueBackgroundJob({
        type: 'STORE_GEOCODE',
        collectionPointId,
        requestedById,
      }).catch((err) => {
        console.error('Auto enqueue geocode job failed:', err);
        errors.push(`自动启动地理编码任务失败: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }),
      enqueueBackgroundJob({
        type: 'STORE_TRANSLATE',
        collectionPointId,
        requestedById,
        targetLanguage: 'en',
        includeCollectionPoint: true,
      }).catch((err) => {
        console.error('Auto enqueue translate job failed:', err);
        errors.push(`自动启动翻译任务失败: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }),
    ]);

    geocodeJob = geoRes?.job ?? null;
    translateJob = transRes?.job ?? null;
  }

  return {
    blockedByCity: false as const,
    success,
    skipped,
    dedupInCurrentCp,
    dedupInOtherCp,
    failed,
    errors,
    jobs: {
      geocodeJob,
      translateJob,
    },
  };
}
