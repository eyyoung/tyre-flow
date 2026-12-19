'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Space, Spin, Typography } from 'antd';
import { AimOutlined, GlobalOutlined } from '@ant-design/icons';
import * as echarts from 'echarts/core';
import {
  LinesChart,
  ScatterChart,
  EffectScatterChart,
  type LinesSeriesOption,
  type ScatterSeriesOption,
  type EffectScatterSeriesOption,
} from 'echarts/charts';
import {
  GeoComponent,
  TooltipComponent,
  type GeoComponentOption,
  type TooltipComponentOption,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useTranslations } from 'next-intl';

echarts.use([
  GeoComponent,
  TooltipComponent,
  LinesChart,
  ScatterChart,
  EffectScatterChart,
  CanvasRenderer,
]);

type RadiationMapOption = echarts.ComposeOption<
  | GeoComponentOption
  | TooltipComponentOption
  | LinesSeriesOption
  | ScatterSeriesOption
  | EffectScatterSeriesOption
>;

export interface MapDistrictStat {
  district: string;
  storeCount: number;
}

export interface MapCollectionPointNode {
  id: string;
  code: string;
  name: string;
  city: string | null;
  coords: [number, number] | null;
  totalStores: number;
  coveredCitiesCount: number;
}

export interface MapCityNode {
  city: string;
  province: string | null;
  storeCount: number;
  coords: [number, number] | null;
  isOverlapped: boolean;
  collectionPoints: Array<{
    id: string;
    code: string;
    name: string;
    storeCount: number;
    districts: MapDistrictStat[];
  }>;
  districts: Array<{
    district: string;
    storeCount: number;
    isOverlapped: boolean;
    collectionPoints: Array<{
      id: string;
      code: string;
      name: string;
      storeCount: number;
    }>;
  }>;
}

export interface MapLinkItem {
  collectionPointId: string;
  collectionPointCode: string;
  collectionPointName: string;
  city: string;
  fromCoords: [number, number];
  toCoords: [number, number];
  storeCount: number;
  isHomeCity: boolean;
  isCityOverlapped: boolean;
  districts: MapDistrictStat[];
}

interface ChinaRadiationMapProps {
  collectionPoints: MapCollectionPointNode[];
  cities: MapCityNode[];
  links: MapLinkItem[];
  filterCpId?: string | null;
  onlyOverlapped?: boolean;
  selectedCity?: string | null;
  selectedCpId?: string | null;
  onSelectCity?: (city: string) => void;
  onSelectCollectionPoint?: (cpId: string) => void;
  height?: number;
}

const CP_PALETTE = [
  '#1677ff',
  '#13c2c2',
  '#52c41a',
  '#722ed1',
  '#fa8c16',
  '#eb2f96',
  '#2f54eb',
  '#a0d911',
  '#faad14',
  '#08979c',
];

const OVERLAP_COLOR = '#f5222d';

let mapRegisteredPromise: Promise<void> | null = null;

function ensureChinaMapRegistered(): Promise<void> {
  if (echarts.getMap('china')) {
    return Promise.resolve();
  }
  if (!mapRegisteredPromise) {
    mapRegisteredPromise = fetch('/maps/china.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load China map (${res.status})`);
        return res.json();
      })
      .then((geoJson) => {
        echarts.registerMap('china', geoJson);
      })
      .catch((err) => {
        mapRegisteredPromise = null;
        throw err;
      });
  }
  return mapRegisteredPromise;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shortenCityName(city: string): string {
  return city.replace(/(?:自治州|地区|市)$/, '') || city;
}

function computeViewport(points: Array<[number, number]>): {
  center: [number, number];
  zoom: number;
} {
  if (points.length === 0) {
    return { center: [105, 35.5], zoom: 1.2 };
  }
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of points) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  const center: [number, number] = [(minLng + maxLng) / 2, (minLat + maxLat) / 2];
  const span = Math.max(maxLng - minLng, (maxLat - minLat) * 1.35);

  if (span < 1.2) return { center, zoom: 7.5 };
  if (span < 2.5) return { center, zoom: 6 };
  if (span < 4.5) return { center, zoom: 4.8 };
  if (span < 8) return { center, zoom: 3.6 };
  if (span < 15) return { center, zoom: 2.5 };
  if (span < 25) return { center, zoom: 1.8 };
  return { center, zoom: 1.25 };
}

export function ChinaRadiationMap({
  collectionPoints,
  cities,
  links,
  filterCpId = null,
  onlyOverlapped = false,
  selectedCity = null,
  selectedCpId = null,
  onSelectCity,
  onSelectCollectionPoint,
  height = 560,
}: ChinaRadiationMapProps) {
  const t = useTranslations();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'focus' | 'china'>('focus');

  // 为每个收集点分配稳定颜色
  const cpColorMap = useMemo(() => {
    const map = new Map<string, string>();
    collectionPoints.forEach((cp, idx) => {
      map.set(cp.id, CP_PALETTE[idx % CP_PALETTE.length]);
    });
    return map;
  }, [collectionPoints]);

  // 根据筛选条件计算可见数据
  const visibleData = useMemo(() => {
    const visLinks = links.filter((l) => {
      if (filterCpId && l.collectionPointId !== filterCpId) return false;
      if (onlyOverlapped && !l.isCityOverlapped) return false;
      return true;
    });

    const visCitySet = new Set(visLinks.map((l) => l.city));
    const visCities = cities.filter((c) => {
      if (!c.coords) return false;
      if (onlyOverlapped && !c.isOverlapped) return false;
      if (filterCpId && !c.collectionPoints.some((cp) => cp.id === filterCpId)) {
        return false;
      }
      return visCitySet.size === 0 ? !filterCpId && !onlyOverlapped : true;
    });

    const visCps = collectionPoints.filter((cp) => {
      if (!cp.coords) return false;
      if (filterCpId && cp.id !== filterCpId) return false;
      if (onlyOverlapped) {
        return visLinks.some((l) => l.collectionPointId === cp.id);
      }
      return true;
    });

    return { visLinks, visCities, visCps };
  }, [links, cities, collectionPoints, filterCpId, onlyOverlapped]);

  const focusPoints = useMemo(() => {
    const pts: Array<[number, number]> = [];
    for (const c of visibleData.visCities) {
      if (c.coords) pts.push(c.coords);
    }
    for (const cp of visibleData.visCps) {
      if (cp.coords) pts.push(cp.coords);
    }
    return pts;
  }, [visibleData]);

  // 初始化地图资源与 ECharts 实例
  useEffect(() => {
    let disposed = false;

    ensureChinaMapRegistered()
      .then(() => {
        if (disposed || !containerRef.current) return;
        const chart = echarts.init(containerRef.current);
        chartRef.current = chart;
        setMapReady(true);
      })
      .catch((err) => {
        if (!disposed) {
          setMapError(err instanceof Error ? err.message : 'Map load failed');
        }
      });

    return () => {
      disposed = true;
      if (chartRef.current) {
        chartRef.current.dispose();
        chartRef.current = null;
      }
    };
  }, []);

  // 自适应窗口缩放
  useEffect(() => {
    if (!mapReady || !containerRef.current) return;
    const ro = new ResizeObserver(() => {
      chartRef.current?.resize();
    });
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [mapReady]);

  // 绑定点击事件
  useEffect(() => {
    const chart = chartRef.current;
    if (!mapReady || !chart) return;

    const handleClick = (params: {
      seriesName?: string;
      data?: unknown;
    }) => {
      const payload = params.data as { kind?: string; city?: string; cpId?: string } | undefined;
      if (!payload) return;
      if (payload.kind === 'city' && payload.city && onSelectCity) {
        onSelectCity(payload.city);
      } else if (payload.kind === 'cp' && payload.cpId && onSelectCollectionPoint) {
        onSelectCollectionPoint(payload.cpId);
      }
    };

    chart.on('click', handleClick);
    return () => {
      chart.off('click', handleClick);
    };
  }, [mapReady, onSelectCity, onSelectCollectionPoint]);

  // 更新图表配置
  useEffect(() => {
    const chart = chartRef.current;
    if (!mapReady || !chart) return;

    const viewport =
      viewMode === 'china'
        ? { center: [105, 35.5] as [number, number], zoom: 1.2 }
        : computeViewport(focusPoints);

    const hasSelection = Boolean(selectedCity || selectedCpId);

    const lineData = visibleData.visLinks
      .filter((l) => !l.isHomeCity)
      .map((l) => {
        const isHighlighted =
          !hasSelection ||
          (selectedCity && l.city === selectedCity) ||
          (selectedCpId && l.collectionPointId === selectedCpId);
        const color = l.isCityOverlapped
          ? OVERLAP_COLOR
          : cpColorMap.get(l.collectionPointId) || '#1677ff';
        const width = Math.min(4.5, Math.max(1.2, Math.log10(l.storeCount + 10) * 1.1));
        return {
          name: `${l.collectionPointName} → ${l.city}`,
          coords: [l.fromCoords, l.toCoords],
          linkMeta: l,
          lineStyle: {
            color,
            width: isHighlighted ? width : 1,
            opacity: isHighlighted ? (l.isCityOverlapped ? 0.92 : 0.72) : 0.14,
            curveness: 0.22,
          },
        };
      });

    const normalCityData = visibleData.visCities
      .filter((c) => !c.isOverlapped && c.coords)
      .map((c) => {
        const primaryCpId = c.collectionPoints[0]?.id;
        const color = (primaryCpId && cpColorMap.get(primaryCpId)) || '#1677ff';
        const isSelected = selectedCity === c.city;
        const isRelatedToSelectedCp =
          Boolean(selectedCpId) && c.collectionPoints.some((cp) => cp.id === selectedCpId);
        const isHighlighted = !hasSelection || isSelected || isRelatedToSelectedCp;
        return {
          kind: 'city' as const,
          city: c.city,
          name: c.city,
          value: [c.coords![0], c.coords![1], c.storeCount],
          cityMeta: c,
          symbolSize: Math.min(26, Math.max(10, Math.sqrt(c.storeCount) * 0.95 + 7)),
          itemStyle: {
            color,
            opacity: isHighlighted ? 0.88 : 0.22,
            borderColor: isSelected ? '#111' : '#fff',
            borderWidth: isSelected ? 2 : 1,
          },
          label: {
            show: isHighlighted,
            formatter: `${shortenCityName(c.city)} (${c.storeCount})`,
            position: 'top' as const,
            color: '#1f2937',
            fontSize: isSelected ? 12 : 11,
            fontWeight: isSelected ? ('bold' as const) : ('normal' as const),
          },
        };
      });

    const overlapCityData = visibleData.visCities
      .filter((c) => c.isOverlapped && c.coords)
      .map((c) => {
        const isSelected = selectedCity === c.city;
        const isRelatedToSelectedCp =
          Boolean(selectedCpId) && c.collectionPoints.some((cp) => cp.id === selectedCpId);
        const isHighlighted = !hasSelection || isSelected || isRelatedToSelectedCp;
        return {
          kind: 'city' as const,
          city: c.city,
          name: c.city,
          value: [c.coords![0], c.coords![1], c.storeCount],
          cityMeta: c,
          symbolSize: Math.min(30, Math.max(14, Math.sqrt(c.storeCount) * 1.05 + 10)),
          itemStyle: {
            color: OVERLAP_COLOR,
            opacity: isHighlighted ? 0.95 : 0.3,
            borderColor: isSelected ? '#111' : '#fff',
            borderWidth: isSelected ? 2 : 1,
          },
          label: {
            show: true,
            formatter: `⚠ ${shortenCityName(c.city)} (${c.storeCount})`,
            position: 'top' as const,
            color: '#cf1322',
            fontSize: 12,
            fontWeight: 'bold' as const,
          },
        };
      });

    const cpNodeData = visibleData.visCps
      .filter((cp) => cp.coords)
      .map((cp) => {
        const color = cpColorMap.get(cp.id) || '#1677ff';
        const isSelected = selectedCpId === cp.id;
        return {
          kind: 'cp' as const,
          cpId: cp.id,
          name: cp.name,
          value: [cp.coords![0], cp.coords![1], cp.totalStores],
          cpMeta: cp,
          symbolSize: isSelected ? 22 : 18,
          itemStyle: {
            color,
            borderColor: '#ffffff',
            borderWidth: 2,
          },
          label: {
            show: true,
            formatter: `${cp.name}`,
            position: 'bottom' as const,
            color: '#0f172a',
            backgroundColor: 'rgba(255,255,255,0.88)',
            padding: [2, 6],
            borderRadius: 4,
            fontSize: 11,
            fontWeight: 'bold' as const,
          },
        };
      });

    const option: RadiationMapOption = {
      backgroundColor: '#f4f7fb',
      tooltip: {
        trigger: 'item',
        confine: true,
        formatter: (params: unknown) => {
          const p = params as {
            data?: {
              cityMeta?: MapCityNode;
              cpMeta?: MapCollectionPointNode;
              linkMeta?: MapLinkItem;
            };
          };
          const d = p.data;
          if (!d) return '';

          if (d.cityMeta) {
            const c = d.cityMeta;
            const header = c.isOverlapped
              ? `<div style="font-weight:600;color:#cf1322;margin-bottom:4px;">⚠ ${escapeHtml(c.city)}（${c.collectionPoints.length} 个收集点重叠）</div>`
              : `<div style="font-weight:600;margin-bottom:4px;">${escapeHtml(c.city)}${c.province ? ` · ${escapeHtml(c.province)}` : ''}</div>`;
            const cpLines = c.collectionPoints
              .map((cp) => {
                const dists = cp.districts
                  .slice(0, 6)
                  .map((x) => `${escapeHtml(x.district)}(${x.storeCount})`)
                  .join('、');
                const more = cp.districts.length > 6 ? ` 等${cp.districts.length}个` : '';
                return `<div style="margin-top:4px;"><b>${escapeHtml(cp.code)} ${escapeHtml(cp.name)}</b>：${cp.storeCount} 家<br/><span style="color:#666;font-size:12px;">${dists}${more}</span></div>`;
              })
              .join('');
            return `${header}${cpLines}`;
          }

          if (d.cpMeta) {
            const cp = d.cpMeta;
            return `<div style="font-weight:600;margin-bottom:4px;">${escapeHtml(cp.code)} · ${escapeHtml(cp.name)}</div>
              <div>所在城市：${escapeHtml(cp.city || '-')}</div>
              <div>活跃门店：${cp.totalStores} 家</div>
              <div>覆盖城市：${cp.coveredCitiesCount} 个</div>`;
          }

          if (d.linkMeta) {
            const l = d.linkMeta;
            const dists = l.districts
              .slice(0, 6)
              .map((x) => `${escapeHtml(x.district)}(${x.storeCount})`)
              .join('、');
            return `<div style="font-weight:600;margin-bottom:4px;">${escapeHtml(l.collectionPointName)} → ${escapeHtml(l.city)}</div>
              <div>门店数：${l.storeCount} 家</div>
              ${dists ? `<div style="color:#666;font-size:12px;margin-top:2px;">区县：${dists}</div>` : ''}`;
          }

          return '';
        },
      },
      geo: {
        map: 'china',
        roam: true,
        center: viewport.center,
        zoom: viewport.zoom,
        scaleLimit: { min: 1, max: 18 },
        itemStyle: {
          areaColor: '#e6edf5',
          borderColor: '#b7c7d9',
          borderWidth: 1,
        },
        emphasis: {
          label: { show: false },
          itemStyle: {
            areaColor: '#d4e4f7',
          },
        },
      },
      series: [
        {
          name: 'radiation-lines',
          type: 'lines',
          coordinateSystem: 'geo',
          zlevel: 1,
          effect: {
            show: true,
            period: 5,
            trailLength: 0.25,
            symbolSize: 4,
          },
          data: lineData,
        },
        {
          name: 'cities',
          type: 'scatter',
          coordinateSystem: 'geo',
          zlevel: 2,
          data: normalCityData,
        },
        {
          name: 'overlapped-cities',
          type: 'effectScatter',
          coordinateSystem: 'geo',
          zlevel: 3,
          showEffectOn: 'render',
          rippleEffect: {
            brushType: 'stroke',
            scale: 3,
            period: 4,
          },
          data: overlapCityData,
        },
        {
          name: 'collection-points',
          type: 'scatter',
          coordinateSystem: 'geo',
          symbol: 'diamond',
          zlevel: 4,
          data: cpNodeData,
        },
      ],
    };

    chart.setOption(option, true);
  }, [mapReady, viewMode, focusPoints, visibleData, cpColorMap, selectedCity, selectedCpId]);

  if (mapError) {
    return (
      <div
        style={{
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#f4f7fb',
          borderRadius: 8,
        }}
      >
        <Typography.Text type="danger">{mapError}</Typography.Text>
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', height, borderRadius: 8, overflow: 'hidden' }}>
      {!mapReady && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 10,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: '#f4f7fb',
          }}
        >
          <Spin />
        </div>
      )}

      <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 5 }}>
        <Space>
          <Button
            size="small"
            type={viewMode === 'focus' ? 'primary' : 'default'}
            icon={<AimOutlined />}
            onClick={() => setViewMode('focus')}
          >
            {t('coverage.focusCovered')}
          </Button>
          <Button
            size="small"
            type={viewMode === 'china' ? 'primary' : 'default'}
            icon={<GlobalOutlined />}
            onClick={() => setViewMode('china')}
          >
            {t('coverage.fullChina')}
          </Button>
        </Space>
      </div>

      <div
        style={{
          position: 'absolute',
          bottom: 12,
          left: 12,
          zIndex: 5,
          background: 'rgba(255,255,255,0.9)',
          padding: '6px 10px',
          borderRadius: 6,
          fontSize: 12,
          border: '1px solid #e5e7eb',
        }}
      >
        <Space size="middle" wrap>
          <span>
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                transform: 'rotate(45deg)',
                background: '#1677ff',
                marginRight: 6,
              }}
            />
            {t('coverage.legendCp')}
          </span>
          <span>
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: '#1677ff',
                marginRight: 6,
              }}
            />
            {t('coverage.legendSingleCity')}
          </span>
          <span>
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: OVERLAP_COLOR,
                marginRight: 6,
              }}
            />
            {t('coverage.legendOverlapCity')}
          </span>
        </Space>
      </div>

      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
    </div>
  );
}
