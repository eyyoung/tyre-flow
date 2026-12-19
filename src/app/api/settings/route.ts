import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import {
  DEFAULT_STORE_IMPORT_BLACKLIST_KEYWORDS,
  DEFAULT_STORE_IMPORT_MIN_NAME_LENGTH,
  DEFAULT_STORE_IMPORT_WHITELIST_KEYWORDS,
  STORE_IMPORT_CONFIG_KEYS,
  parseKeywordList,
} from '@/lib/store-import-constants';

// 默认配置
const defaultConfigs: Record<string, { value: string; description: string; category: string }> = {
  store_count_min: {
    value: '1000',
    description: '每收集点最小门店数',
    category: 'store',
  },
  store_count_max: {
    value: '4000',
    description: '每收集点最大门店数',
    category: 'store',
  },
  collection_vehicle_count: {
    value: '10',
    description: '收集车辆默认数量',
    category: 'vehicle',
  },
  transfer_vehicle_count: {
    value: '5',
    description: '转移车辆默认数量',
    category: 'vehicle',
  },
  collection_vehicle_load: {
    value: '2000',
    description: '收集车默认载重（kg）',
    category: 'vehicle',
  },
  transfer_vehicle_load: {
    value: '30000',
    description: '转移车默认载重（kg）',
    category: 'vehicle',
  },
  tire_weight_kg: {
    value: '10',
    description: '单条轮胎重量（kg）',
    category: 'ledger',
  },
  collection_tire_limit: {
    value: '200',
    description: '单次收集条数上限',
    category: 'ledger',
  },
  collection_interval_days: {
    value: '7',
    description: '门店收集间隔天数',
    category: 'ledger',
  },
  collection_interval_min: {
    value: '7',
    description: '收集最小间隔（天）',
    category: 'ledger',
  },
  collection_interval_max: {
    value: '15',
    description: '收集最大间隔（天）',
    category: 'ledger',
  },
  cold_store_ratio: {
    value: '0.1',
    description: '冷门门店比例',
    category: 'ledger',
  },
  loss_ratio_min: {
    value: '0.001',
    description: '折损比例最小值',
    category: 'ledger',
  },
  loss_ratio_max: {
    value: '0.005',
    description: '折损比例最大值',
    category: 'ledger',
  },
  route_plan_scheduler_enabled: {
    value: 'true',
    description: '自动路径规划调度器开关（true/false），做门店迁移或修正收集点坐标前先关闭',
    category: 'route_plan',
  },
  [STORE_IMPORT_CONFIG_KEYS.MIN_NAME_LENGTH]: {
    value: String(DEFAULT_STORE_IMPORT_MIN_NAME_LENGTH),
    description: '门店导入名称最小长度（1-50）',
    category: 'store_import',
  },
  [STORE_IMPORT_CONFIG_KEYS.WHITELIST_KEYWORDS]: {
    value: DEFAULT_STORE_IMPORT_WHITELIST_KEYWORDS.join(','),
    description: '门店导入名称白名单关键词（逗号分隔，留空不拦截）',
    category: 'store_import',
  },
  [STORE_IMPORT_CONFIG_KEYS.BLACKLIST_KEYWORDS]: {
    value: DEFAULT_STORE_IMPORT_BLACKLIST_KEYWORDS.join(','),
    description: '门店导入名称黑名单关键词（逗号分隔）',
    category: 'store_import',
  },
};

// 只接受 true/false 的布尔配置
const booleanConfigKeys = new Set(['route_plan_scheduler_enabled']);
// 关键词列表配置（保存时自动归一化为英文逗号分隔）
const keywordConfigKeys = new Set<string>([
  STORE_IMPORT_CONFIG_KEYS.WHITELIST_KEYWORDS,
  STORE_IMPORT_CONFIG_KEYS.BLACKLIST_KEYWORDS,
]);

// 获取配置列表（管理员专用）
export async function GET(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async () => {
    try {
      const configs = await prisma.systemConfig.findMany({
        orderBy: { key: 'asc' },
      });

      // 合并默认配置和数据库配置
      const configMap = new Map(configs.map((c) => [c.key, c]));
      const result: Record<string, { value: string; description: string; category: string }> = {};

      for (const [key, defaultConfig] of Object.entries(defaultConfigs)) {
        const dbConfig = configMap.get(key);
        result[key] = {
          value: dbConfig?.value ?? defaultConfig.value,
          description: defaultConfig.description,
          category: defaultConfig.category,
        };
      }

      return NextResponse.json({ data: result });
    } catch (error) {
      console.error('Get settings error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}

// 更新配置（管理员专用）
export async function PUT(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async () => {
    try {
      const body = await request.json();
      const configs = body.configs as Record<string, string>;

      // 验证配置键是否合法并规整值
      const normalizedConfigs: Record<string, string> = {};
      for (const [key, rawValue] of Object.entries(configs)) {
        const value = String(rawValue ?? '');
        if (!defaultConfigs[key]) {
          return NextResponse.json(
            { message: `Invalid config key: ${key}` },
            { status: 400 }
          );
        }
        if (booleanConfigKeys.has(key) && value !== 'true' && value !== 'false') {
          return NextResponse.json(
            { message: `Config ${key} must be true or false` },
            { status: 400 }
          );
        }
        if (key === STORE_IMPORT_CONFIG_KEYS.MIN_NAME_LENGTH) {
          const parsed = parseInt(value, 10);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50 || String(parsed) !== value.trim()) {
            return NextResponse.json(
              { message: `Config ${key} must be an integer between 1 and 50` },
              { status: 400 }
            );
          }
          normalizedConfigs[key] = String(parsed);
          continue;
        }
        if (keywordConfigKeys.has(key)) {
          normalizedConfigs[key] = parseKeywordList(value).join(',');
          continue;
        }
        normalizedConfigs[key] = value;
      }

      // 批量更新或创建配置
      for (const [key, value] of Object.entries(normalizedConfigs)) {
        await prisma.systemConfig.upsert({
          where: { key },
          update: { value },
          create: {
            key,
            value,
            description: defaultConfigs[key].description,
            category: defaultConfigs[key].category,
          },
        });
      }

      return NextResponse.json({ message: 'Settings updated successfully' });
    } catch (error) {
      console.error('Update settings error:', error);
      return NextResponse.json(
        { message: 'Internal server error' },
        { status: 500 }
      );
    }
  });
}
