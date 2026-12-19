/**
 * 全国行政区划解析与地级市中心坐标查询（服务端专用）
 *
 * 依赖 china-area-data/data.json 与 src/data/china-city-coords.json，
 * 请勿在客户端组件中直接引入以免增大前端 bundle。
 */

import rawPcaa from 'china-area-data/data.json';
import rawCityCoords from '@/data/china-city-coords.json';

type PcaaTree = Record<string, Record<string, string>>;

const pcaa = rawPcaa as PcaaTree;
const cityCoordsMap = rawCityCoords as unknown as Record<string, [number, number]>;

const MUNICIPALITIES = new Set(['北京市', '天津市', '上海市', '重庆市']);

const INVALID_PLACEHOLDERS = new Set([
  '市辖区',
  '县',
  '省直辖县级行政区划',
  '自治区直辖县级行政区划',
  '市',
]);

const NON_ADMIN_DISTRICT_TERMS = [
  '经济开发',
  '高新',
  '工业',
  '产业',
  '保税',
  '物流',
  '商圈',
  '社区',
  '路',
  '街',
  '道',
  '巷',
  '镇',
  '乡',
  '村',
  '花园',
  '小区',
  '大厦',
  '广场',
  '超市',
  '市场',
  '中心',
  '园',
  '厂',
  '店',
];

function stripSuffix(name: string, suffixes: string[]): string {
  const trimmed = name.trim();
  for (const suffix of suffixes) {
    if (trimmed.length > suffix.length + 1 && trimmed.endsWith(suffix)) {
      return trimmed.slice(0, -suffix.length);
    }
  }
  return trimmed;
}

const PROVINCE_SUFFIXES = [
  '维吾尔自治区',
  '壮族自治区',
  '回族自治区',
  '特别行政区',
  '自治区',
  '省',
  '市',
];

const CITY_SUFFIXES = ['自治州', '地区', '林区', '盟', '市'];

const provinceNames: string[] = [];
const provinceAliasToFull = new Map<string, string>();
const provinceToCities = new Map<string, string[]>();
const cityToProvince = new Map<string, string>();
const cityCoreToCandidates = new Map<string, string[]>();
const cityToDistricts = new Map<string, string[]>();
const districtToCities = new Map<string, string[]>();
const cityFullNamesSet = new Set<string>();

function addMapArrayUnique(map: Map<string, string[]>, key: string, value: string) {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  if (!list.includes(value)) {
    list.push(value);
  }
}

function registerCity(provName: string, cityName: string, districts: string[]) {
  cityFullNamesSet.add(cityName);
  cityToProvince.set(cityName, provName);
  addMapArrayUnique(provinceToCities, provName, cityName);

  const core = stripSuffix(cityName, CITY_SUFFIXES);
  if (core.length >= 2) {
    addMapArrayUnique(cityCoreToCandidates, core, cityName);
  }

  const validDistricts = districts.filter(
    (d) => d && !INVALID_PLACEHOLDERS.has(d)
  );
  const existing = cityToDistricts.get(cityName) || [];
  const merged = [...new Set([...existing, ...validDistricts])].sort(
    (a, b) => b.length - a.length
  );
  cityToDistricts.set(cityName, merged);

  for (const dist of validDistricts) {
    if (dist.length >= 2) {
      addMapArrayUnique(districtToCities, dist, cityName);
    }
  }
}

// 初始化索引
for (const [provCode, provName] of Object.entries(pcaa['86'] || {})) {
  provinceNames.push(provName);
  provinceAliasToFull.set(provName, provName);
  const provShort = stripSuffix(provName, PROVINCE_SUFFIXES);
  if (provShort.length >= 2) {
    provinceAliasToFull.set(provShort, provName);
  }

  const level2 = pcaa[provCode] || {};

  if (MUNICIPALITIES.has(provName)) {
    const districts: string[] = [];
    for (const subCode of Object.keys(level2)) {
      const level3 = pcaa[subCode] || {};
      districts.push(...Object.values(level3));
    }
    registerCity(provName, provName, districts);
    continue;
  }

  for (const [cityCode, cityName] of Object.entries(level2)) {
    if (
      cityName === '省直辖县级行政区划' ||
      cityName === '自治区直辖县级行政区划'
    ) {
      // 县级直辖单位直接提升为独立城市条目
      const children = pcaa[cityCode] || {};
      for (const childName of Object.values(children)) {
        if (childName && !INVALID_PLACEHOLDERS.has(childName)) {
          registerCity(provName, childName, [childName]);
        }
      }
      continue;
    }

    if (INVALID_PLACEHOLDERS.has(cityName)) {
      continue;
    }

    const level3 = pcaa[cityCode] || {};
    registerCity(provName, cityName, Object.values(level3));
  }
}

const allProvinceNamesSorted = [...provinceNames].sort(
  (a, b) => b.length - a.length
);
const allProvinceShortsSorted = [...provinceAliasToFull.keys()]
  .filter((k) => !provinceNames.includes(k))
  .sort((a, b) => b.length - a.length);
const allCityFullNamesSorted = [...cityFullNamesSet].sort(
  (a, b) => b.length - a.length
);
const allCityCoresSorted = [...cityCoreToCandidates.keys()].sort(
  (a, b) => b.length - a.length
);
const allDistrictNamesSorted = [...districtToCities.keys()].sort(
  (a, b) => b.length - a.length
);

function cleanAdminText(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed || INVALID_PLACEHOLDERS.has(trimmed)) return '';
  return trimmed;
}

function normalizeProvince(raw: string | null | undefined): string | null {
  const cleaned = cleanAdminText(raw);
  if (!cleaned) return null;
  if (provinceAliasToFull.has(cleaned)) {
    return provinceAliasToFull.get(cleaned)!;
  }
  const short = stripSuffix(cleaned, PROVINCE_SUFFIXES);
  return provinceAliasToFull.get(short) || cleaned;
}

function normalizeCity(
  raw: string | null | undefined,
  province: string | null
): string | null {
  const cleaned = cleanAdminText(raw);
  if (!cleaned) return null;
  if (cityFullNamesSet.has(cleaned)) return cleaned;

  const core = stripSuffix(cleaned, CITY_SUFFIXES);
  const candidates = cityCoreToCandidates.get(core);
  if (candidates && candidates.length > 0) {
    if (province) {
      const inProv = candidates.find((c) => cityToProvince.get(c) === province);
      if (inProv) return inProv;
    }
    if (candidates.length === 1) return candidates[0];
  }

  // 有时导入表把县级市填在 city 列
  if (districtToCities.has(cleaned)) {
    const parentCities = districtToCities.get(cleaned)!;
    if (province) {
      const inProv = parentCities.find((c) => cityToProvince.get(c) === province);
      if (inProv) return inProv;
    }
    if (parentCities.length === 1) return parentCities[0];
  }

  return cleaned;
}

function detectProvinceFromAddress(address: string): string | null {
  if (!address) return null;
  for (const name of allProvinceNamesSorted) {
    if (address.includes(name)) return name;
  }
  for (const short of allProvinceShortsSorted) {
    if (address.includes(short)) {
      return provinceAliasToFull.get(short) || null;
    }
  }
  return null;
}

function detectCityFromAddress(
  address: string,
  province: string | null
): string | null {
  if (!address) return null;

  // 1. 已知省份下优先匹配城市全称与简称
  if (province) {
    const provCities = provinceToCities.get(province) || [];
    const sorted = [...provCities].sort((a, b) => b.length - a.length);
    for (const c of sorted) {
      if (address.includes(c)) return c;
    }
    for (const c of sorted) {
      const core = stripSuffix(c, CITY_SUFFIXES);
      if (core.length >= 2 && address.includes(core)) {
        return c;
      }
    }
  }

  // 2. 全国城市全称（长度降序）
  for (const c of allCityFullNamesSorted) {
    if (address.includes(c)) return c;
  }

  // 3. 通过地址中的区/县反推所属城市（如“霍邱县蓼城东路” -> 六安市）
  for (const dist of allDistrictNamesSorted) {
    if (dist.length < 2 || !address.includes(dist)) continue;
    const cities = districtToCities.get(dist) || [];
    if (province) {
      const inProv = cities.find((c) => cityToProvince.get(c) === province);
      if (inProv) return inProv;
    }
    if (cities.length === 1) return cities[0];
  }

  // 4. 无歧义城市简称
  for (const core of allCityCoresSorted) {
    const candidates = cityCoreToCandidates.get(core) || [];
    if (candidates.length === 1 && address.includes(core)) {
      return candidates[0];
    }
  }

  return null;
}

function detectDistrictFromAddress(
  address: string,
  city: string | null
): string | null {
  if (!address) return null;

  if (city) {
    const districts = cityToDistricts.get(city) || [];
    for (const d of districts) {
      if (address.includes(d)) return d;
    }

    // 紧跟城市后的区县正则兜底
    const idx = address.indexOf(city);
    const tail = idx >= 0 ? address.slice(idx + city.length) : address;
    const match = tail.match(/^([\u4e00-\u9fa5]{2,8}(?:区|县|市|旗))/);
    if (match) {
      const candidate = match[1];
      if (
        !INVALID_PLACEHOLDERS.has(candidate) &&
        !NON_ADMIN_DISTRICT_TERMS.some((term) => candidate.includes(term))
      ) {
        return candidate;
      }
    }
  }

  return null;
}

/**
 * 解析门店规范的省 / 市 / 区县
 * 优先尊重已有有效字段；缺失时从 address 和全国行政区划词库中推断补全。
 */
export function resolveStoreRegion(input: {
  province?: string | null;
  city?: string | null;
  district?: string | null;
  address?: string | null;
}): { province: string | null; city: string | null; district: string | null } {
  const address = (input.address || '').trim();
  let province = normalizeProvince(input.province);
  if (!province) {
    province = detectProvinceFromAddress(address);
  }

  let city = normalizeCity(input.city, province);
  if (!city) {
    city = detectCityFromAddress(address, province);
  } else if (!cityFullNamesSet.has(city)) {
    // 非标准城市值时尝试从地址补一次规范地级市
    const inferred = detectCityFromAddress(address, province);
    if (inferred) city = inferred;
  }

  if (!province && city) {
    province = cityToProvince.get(city) || null;
  }

  let district = cleanAdminText(input.district) || null;
  if (!district) {
    district = detectDistrictFromAddress(address, city);
  }

  // 若仍然只有区县没有城市，再反查一次
  if (!city && district) {
    const parentCities = districtToCities.get(district) || [];
    if (province) {
      const inProv = parentCities.find((c) => cityToProvince.get(c) === province);
      if (inProv) city = inProv;
    } else if (parentCities.length === 1) {
      city = parentCities[0];
    }
    if (!province && city) {
      province = cityToProvince.get(city) || null;
    }
  }

  return { province, city, district };
}

/** 获取地级市或直辖市的离线中心坐标 [lng, lat] */
export function getCityCoords(
  cityName: string | null | undefined
): [number, number] | null {
  const cleaned = cleanAdminText(cityName);
  if (!cleaned) return null;

  if (cityCoordsMap[cleaned]) {
    return cityCoordsMap[cleaned];
  }

  const normalized = normalizeCity(cleaned, null);
  if (normalized && cityCoordsMap[normalized]) {
    return cityCoordsMap[normalized];
  }

  const core = stripSuffix(cleaned, CITY_SUFFIXES);
  if (core.length >= 2) {
    const matchedKey = Object.keys(cityCoordsMap).find(
      (k) => stripSuffix(k, CITY_SUFFIXES) === core
    );
    if (matchedKey) return cityCoordsMap[matchedKey];
  }

  return null;
}

/** 归一化城市名用于跨收集点比较（返回标准地级市全称或去空白原文） */
export function getCityCoreName(cityName: string | null | undefined): string {
  const cleaned = cleanAdminText(cityName);
  if (!cleaned) return '';
  return stripSuffix(cleaned, CITY_SUFFIXES);
}
