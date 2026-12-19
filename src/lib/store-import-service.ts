/**
 * 门店导入清洗与两步式暂存服务（服务端专用）
 *
 * preview 与 commit 都在 tyre-flow-web 进程内执行，可通过 os.tmpdir() 共享暂存文件；
 * 与 tyre-flow-worker 进程之间仅通过 PostgreSQL 交互。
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
  cleanupAddressFields,
  extractStoreCandidates,
  parseTabularFile,
  type ParsedStoreCandidate,
} from './store-import-parser';
import { checkCityConsistency, rowMentionsCity } from './store-city-check';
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

/** 收集点内三重去重（信用代码、名称|地址、法人|电话） */
async function loadExistingStoreKeys(
  collectionPointId: string,
  candidates: ParsedStoreCandidate[]
) {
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
            collectionPointId,
            businessLicense: { in: [...new Set(licenses)] },
          },
          select: { businessLicense: true },
        })
      : Promise.resolve([]),
    nameAddressPairs.length > 0
      ? prisma.store.findMany({
          where: {
            collectionPointId,
            OR: nameAddressPairs,
          },
          select: { name: true, address: true },
        })
      : Promise.resolve([]),
    legalPhonePairs.length > 0
      ? prisma.store.findMany({
          where: {
            collectionPointId,
            OR: legalPhonePairs,
          },
          select: { legalPerson: true, contactPhone: true },
        })
      : Promise.resolve([]),
  ]);

  const licenseSet = new Set(
    existingLicenses.map((s) => s.businessLicense).filter(Boolean) as string[]
  );
  const nameAddressSet = new Set(
    existingStores.map((s) => `${s.name}|${s.address}`)
  );
  const legalPhoneSet = new Set(
    existingLegalPhones
      .filter((s) => s.legalPerson && s.contactPhone)
      .map((s) => `${s.legalPerson}|${s.contactPhone}`)
  );

  return { licenseSet, nameAddressSet, legalPhoneSet };
}

function deduplicateAgainstDb(
  cleanedBatch: ParsedStoreCandidate[],
  dbKeys: Awaited<ReturnType<typeof loadExistingStoreKeys>>
): { ready: ParsedStoreCandidate[]; dedupInDb: number } {
  const ready: ParsedStoreCandidate[] = [];
  let dedupInDb = 0;

  for (const s of cleanedBatch) {
    if (s.businessLicense && dbKeys.licenseSet.has(s.businessLicense)) {
      dedupInDb++;
      continue;
    }
    if (dbKeys.nameAddressSet.has(`${s.name}|${s.address}`)) {
      dedupInDb++;
      continue;
    }
    if (
      s.legalPerson &&
      s.contactPhone &&
      dbKeys.legalPhoneSet.has(`${s.legalPerson}|${s.contactPhone}`)
    ) {
      dedupInDb++;
      continue;
    }
    ready.push(s);
  }

  return { ready, dedupInDb };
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

  // 库内去重与城市校验
  const dbKeys = await loadExistingStoreKeys(collectionPointId, cleanedBatchStores);
  const { ready: readyStores, dedupInDb } = deduplicateAgainstDb(
    cleanedBatchStores,
    dbKeys
  );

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
      dedupInDb,
      readyCount: readyStores.length,
      withCoordsCount,
      needGeocodeCount,
    },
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

  // 针对最终目标收集点重新做 DB 去重与城市一致性校验
  const dbKeys = await loadExistingStoreKeys(
    collectionPointId,
    payload.cleanedBatchStores
  );
  const { ready: readyStores, dedupInDb } = deduplicateAgainstDb(
    payload.cleanedBatchStores,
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

  const storesToCreate = readyStores.map((rawStore, idx) => {
    const s = cleanupAddressFields(rawStore);
    return {
      code: generateStoreCode(cp.code, idx),
      name: s.name,
      businessLicense: s.businessLicense || null,
      legalPerson: s.legalPerson || null,
      address: s.address,
      province: s.province || null,
      city: s.city || null,
      district: s.district || null,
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
    failed,
    errors,
    jobs: {
      geocodeJob,
      translateJob,
    },
  };
}
