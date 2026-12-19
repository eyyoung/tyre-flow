/**
 * 地址防重拼工具（前后端共用，无重依赖）
 *
 * 按 省 -> 市 -> 区县 -> 详细地址 的顺序拼接完整地址，
 * 若详细地址（或已拼接前缀）已包含某段，则跳过避免出现 "安徽省安徽省六安市..."。
 */
export function buildDeduplicatedFullAddress(parts: {
  province?: string | null;
  city?: string | null;
  district?: string | null;
  address?: string | null;
}): string {
  const address = (parts.address || '').trim();
  const prefixes: string[] = [];

  for (const raw of [parts.province, parts.city, parts.district]) {
    const seg = (raw || '').trim();
    if (!seg) continue;
    if (address.includes(seg)) continue;
    if (prefixes.some((p) => p.includes(seg) || seg.includes(p))) continue;
    prefixes.push(seg);
  }

  return `${prefixes.join('')}${address}`;
}
