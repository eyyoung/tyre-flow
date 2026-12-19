'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Divider,
  Empty,
  Input,
  Row,
  Select,
  Space,
  Spin,
  Statistic,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  App,
} from 'antd';
import {
  AimOutlined,
  CheckCircleOutlined,
  EnvironmentOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  SearchOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslations } from 'next-intl';
import type { ColumnsType } from 'antd/es/table';
import {
  ChinaRadiationMap,
  type MapCityNode,
  type MapDistrictStat,
  type MapLinkItem,
} from '@/components/map/ChinaRadiationMap';

const { Title, Text } = Typography;

interface CoveredCityItem {
  city: string;
  province: string | null;
  storeCount: number;
  isHomeCity: boolean;
  isOverlapped: boolean;
  districts: MapDistrictStat[];
}

interface CoverageCollectionPoint {
  id: string;
  code: string;
  name: string;
  province: string | null;
  city: string | null;
  status: 'ACTIVE' | 'DISABLED';
  coords: [number, number] | null;
  totalStores: number;
  coveredCitiesCount: number;
  coveredCities: CoveredCityItem[];
}

interface DuplicateGroupItem {
  storeId: string;
  storeCode: string;
  storeName: string;
  address: string;
  collectionPointId: string;
  collectionPointCode: string;
  collectionPointName: string;
}

interface DuplicateGroup {
  matchType: 'LICENSE' | 'NAME_ADDRESS';
  key: string;
  collectionPointCount: number;
  storeCount: number;
  items: DuplicateGroupItem[];
}

interface CoverageResponse {
  summary: {
    collectionPointsCount: number;
    coveredCitiesCount: number;
    overlappedCitiesCount: number;
    duplicateGroupsCount: number;
    duplicateAffectedStoresCount: number;
    totalActiveStores: number;
    uncategorizedStoresCount: number;
  };
  collectionPoints: CoverageCollectionPoint[];
  cities: MapCityNode[];
  links: MapLinkItem[];
  duplicateStores: {
    totalGroups: number;
    totalAffectedStores: number;
    byLicenseCount: number;
    byNameAddressCount: number;
    groups: DuplicateGroup[];
  };
}

function normalizeQuery(raw: string): string {
  return raw
    .trim()
    .replace(/(?:自治州|地区|县|市|区)$/, '');
}

export default function CollectionPointCoveragePage() {
  const t = useTranslations();
  const { message } = App.useApp();

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<CoverageResponse | null>(null);
  const [quickQuery, setQuickQuery] = useState('');
  const [filterCpId, setFilterCpId] = useState<string | null>(null);
  const [onlyOverlapped, setOnlyOverlapped] = useState(false);
  const [selectedCity, setSelectedCity] = useState<string | null>(null);
  const [selectedCpId, setSelectedCpId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<string>('cities');

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/collection-points/coverage');
      const json = await res.json();
      if (res.ok) {
        setData(json);
      } else {
        message.error(json.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [message, t]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  // 企查查搜前快速查重反馈
  const quickSearchResult = useMemo(() => {
    const trimmed = quickQuery.trim();
    if (!trimmed || !data) return null;
    const core = normalizeQuery(trimmed) || trimmed;

    // 精确/包含匹配城市或区县
    const matchedCps = new Map<string, { code: string; name: string; storeCount: number }>();
    const matchedCities: string[] = [];

    for (const c of data.cities) {
      const cityMatched = c.city.includes(core) || (c.province?.includes(core) ?? false);
      const matchedDists = c.districts.filter((d) => d.district.includes(core));
      if (!cityMatched && matchedDists.length === 0) continue;

      matchedCities.push(c.city);
      if (cityMatched) {
        for (const cp of c.collectionPoints) {
          const prev = matchedCps.get(cp.id);
          if (prev) prev.storeCount += cp.storeCount;
          else matchedCps.set(cp.id, { code: cp.code, name: cp.name, storeCount: cp.storeCount });
        }
      } else {
        for (const d of matchedDists) {
          for (const cp of d.collectionPoints) {
            const prev = matchedCps.get(cp.id);
            if (prev) prev.storeCount += cp.storeCount;
            else matchedCps.set(cp.id, { code: cp.code, name: cp.name, storeCount: cp.storeCount });
          }
        }
      }
    }

    const cps = [...matchedCps.values()].sort((a, b) => b.storeCount - a.storeCount);
    const totalCount = cps.reduce((sum, x) => sum + x.storeCount, 0);
    return {
      query: trimmed,
      core,
      cps,
      totalCount,
      matchedCities,
    };
  }, [quickQuery, data]);

  // 城市列表过滤
  const filteredCities = useMemo(() => {
    if (!data) return [];
    const core = quickQuery.trim() ? normalizeQuery(quickQuery) || quickQuery.trim() : '';
    return data.cities.filter((c) => {
      if (onlyOverlapped && !c.isOverlapped) return false;
      if (filterCpId && !c.collectionPoints.some((cp) => cp.id === filterCpId)) {
        return false;
      }
      if (core) {
        const hitCity = c.city.includes(core) || (c.province?.includes(core) ?? false);
        const hitDist = c.districts.some((d) => d.district.includes(core));
        if (!hitCity && !hitDist) return false;
      }
      return true;
    });
  }, [data, onlyOverlapped, filterCpId, quickQuery]);

  const selectedCityObj = useMemo(
    () => (selectedCity && data ? data.cities.find((c) => c.city === selectedCity) ?? null : null),
    [selectedCity, data]
  );

  const selectedCpObj = useMemo(
    () =>
      selectedCpId && data
        ? data.collectionPoints.find((cp) => cp.id === selectedCpId) ?? null
        : null,
    [selectedCpId, data]
  );

  const overlappedCities = useMemo(
    () => (data ? data.cities.filter((c) => c.isOverlapped) : []),
    [data]
  );

  const handleSelectCity = useCallback((city: string) => {
    setSelectedCity(city);
    setSelectedCpId(null);
  }, []);

  const handleSelectCp = useCallback((cpId: string) => {
    setSelectedCpId(cpId);
    setSelectedCity(null);
  }, []);

  const cityColumns: ColumnsType<MapCityNode> = [
    {
      title: t('coverage.colProvince'),
      dataIndex: 'province',
      key: 'province',
      width: 110,
      render: (v) => v || '-',
    },
    {
      title: t('coverage.colCity'),
      dataIndex: 'city',
      key: 'city',
      width: 130,
      render: (v, record) => (
        <Space size={4}>
          <Text strong>{v}</Text>
          <Text type="secondary">({record.storeCount})</Text>
        </Space>
      ),
    },
    {
      title: t('coverage.colStatus'),
      key: 'status',
      width: 110,
      render: (_, record) =>
        record.isOverlapped ? (
          <Tag color="error" icon={<WarningOutlined />}>
            {t('coverage.overlapTag')} ({record.collectionPoints.length})
          </Tag>
        ) : (
          <Tag color="success">{t('coverage.singleTag')}</Tag>
        ),
    },
    {
      title: t('coverage.colOwnerCps'),
      key: 'collectionPoints',
      width: 260,
      render: (_, record) => (
        <Space size={[4, 4]} wrap>
          {record.collectionPoints.map((cp) => (
            <Tag
              key={cp.id}
              color={record.isOverlapped ? 'red' : 'blue'}
              style={{ cursor: 'pointer' }}
              onClick={() => handleSelectCp(cp.id)}
            >
              {cp.code} {cp.name} ({cp.storeCount})
            </Tag>
          ))}
        </Space>
      ),
    },
    {
      title: t('coverage.colDistricts'),
      key: 'districts',
      render: (_, record) => (
        <Space size={[4, 4]} wrap>
          {record.districts.map((d) => (
            <Tag
              key={d.district}
              color={d.isOverlapped ? 'volcano' : 'default'}
            >
              {d.isOverlapped ? '⚠ ' : ''}
              {d.district} ({d.storeCount})
            </Tag>
          ))}
        </Space>
      ),
    },
    {
      title: t('coverage.colAction'),
      key: 'action',
      width: 100,
      fixed: 'right',
      render: (_, record) =>
        record.coords ? (
          <Button
            type="link"
            size="small"
            icon={<AimOutlined />}
            onClick={() => handleSelectCity(record.city)}
          >
            {t('coverage.locateOnMap')}
          </Button>
        ) : (
          '-'
        ),
    },
  ];

  const cpColumns: ColumnsType<CoverageCollectionPoint> = [
    {
      title: t('collectionPoints.code'),
      dataIndex: 'code',
      key: 'code',
      width: 120,
    },
    {
      title: t('collectionPoints.name'),
      dataIndex: 'name',
      key: 'name',
      width: 150,
    },
    {
      title: t('collectionPoints.city'),
      dataIndex: 'city',
      key: 'city',
      width: 110,
      render: (v) => v || '-',
    },
    {
      title: t('coverage.colTotalStores'),
      dataIndex: 'totalStores',
      key: 'totalStores',
      width: 100,
      align: 'right',
    },
    {
      title: t('coverage.colCoveredCitiesCount'),
      dataIndex: 'coveredCitiesCount',
      key: 'coveredCitiesCount',
      width: 110,
      align: 'right',
    },
    {
      title: t('coverage.colCoveredCities'),
      key: 'coveredCities',
      render: (_, record) => (
        <Space direction="vertical" size={4} style={{ width: '100%' }}>
          {record.coveredCities.map((c) => (
            <div key={c.city}>
              <Space size={[4, 4]} wrap>
                <Tag
                  color={c.isOverlapped ? 'error' : c.isHomeCity ? 'green' : 'blue'}
                  style={{ cursor: 'pointer' }}
                  onClick={() => handleSelectCity(c.city)}
                >
                  {c.isOverlapped ? '⚠ ' : ''}
                  {c.city} ({c.storeCount})
                  {c.isHomeCity ? ` · ${t('coverage.homeCityTag')}` : ''}
                </Tag>
                {c.districts.map((d) => (
                  <Text key={d.district} type="secondary" style={{ fontSize: 12 }}>
                    {d.district}({d.storeCount})
                  </Text>
                ))}
              </Space>
            </div>
          ))}
        </Space>
      ),
    },
    {
      title: t('coverage.colAction'),
      key: 'action',
      width: 100,
      fixed: 'right',
      render: (_, record) => (
        <Button
          type="link"
          size="small"
          icon={<AimOutlined />}
          onClick={() => {
            setFilterCpId(record.id);
            handleSelectCp(record.id);
          }}
        >
          {t('coverage.focusOnMap')}
        </Button>
      ),
    },
  ];

  const dupColumns: ColumnsType<DuplicateGroup> = [
    {
      title: t('coverage.dupMatchType'),
      dataIndex: 'matchType',
      key: 'matchType',
      width: 150,
      render: (type) => (
        <Tag color={type === 'LICENSE' ? 'red' : 'orange'}>
          {type === 'LICENSE' ? t('coverage.dupByLicense') : t('coverage.dupByNameAddress')}
        </Tag>
      ),
    },
    {
      title: t('coverage.dupKey'),
      dataIndex: 'key',
      key: 'key',
      width: 240,
      ellipsis: true,
    },
    {
      title: t('coverage.dupStores'),
      key: 'items',
      render: (_, record) => (
        <Space direction="vertical" size={2}>
          {record.items.map((item) => (
            <div key={item.storeId}>
              <Tag color="volcano">
                {item.collectionPointCode} {item.collectionPointName}
              </Tag>
              <Text strong>{item.storeName}</Text>{' '}
              <Text type="secondary">({item.storeCode})</Text>
            </div>
          ))}
        </Space>
      ),
    },
  ];

  return (
    <div>
      <Title level={4} style={{ marginBottom: 16 }}>
        <RadarChartOutlined style={{ marginRight: 8 }} />
        {t('coverage.title')}
      </Title>

      <Alert
        message={t('coverage.description')}
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
      />

      {data && data.summary.uncategorizedStoresCount > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('coverage.uncategorizedWarning', {
            count: data.summary.uncategorizedStoresCount,
          })}
        />
      )}

      <Spin spinning={loading}>
        {/* 顶部 KPI */}
        <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
          <Col xs={12} sm={8} lg={4} xl={4}>
            <Card size="small">
              <Statistic
                title={t('coverage.kpiCollectionPoints')}
                value={data?.summary.collectionPointsCount ?? 0}
                prefix={<EnvironmentOutlined />}
              />
            </Card>
          </Col>
          <Col xs={12} sm={8} lg={5} xl={5}>
            <Card size="small">
              <Statistic
                title={t('coverage.kpiCoveredCities')}
                value={data?.summary.coveredCitiesCount ?? 0}
                valueStyle={{ color: '#1677ff' }}
              />
            </Card>
          </Col>
          <Col xs={12} sm={8} lg={5} xl={5}>
            <Card
              size="small"
              style={{ cursor: 'pointer' }}
              onClick={() => setOnlyOverlapped((v) => !v)}
            >
              <Statistic
                title={t('coverage.kpiOverlappedCities')}
                value={data?.summary.overlappedCitiesCount ?? 0}
                valueStyle={{
                  color:
                    (data?.summary.overlappedCitiesCount ?? 0) > 0
                      ? '#cf1322'
                      : '#3f8600',
                }}
                prefix={
                  (data?.summary.overlappedCitiesCount ?? 0) > 0 ? (
                    <WarningOutlined />
                  ) : (
                    <CheckCircleOutlined />
                  )
                }
              />
            </Card>
          </Col>
          <Col xs={12} sm={8} lg={5} xl={5}>
            <Card
              size="small"
              style={{ cursor: 'pointer' }}
              onClick={() => setActiveTab('duplicates')}
            >
              <Statistic
                title={t('coverage.kpiDuplicateGroups')}
                value={data?.summary.duplicateGroupsCount ?? 0}
                valueStyle={{
                  color:
                    (data?.summary.duplicateGroupsCount ?? 0) > 0
                      ? '#cf1322'
                      : '#3f8600',
                }}
                prefix={
                  (data?.summary.duplicateGroupsCount ?? 0) > 0 ? (
                    <WarningOutlined />
                  ) : (
                    <CheckCircleOutlined />
                  )
                }
              />
            </Card>
          </Col>
          <Col xs={12} sm={8} lg={5} xl={5}>
            <Card size="small">
              <Statistic
                title={t('coverage.kpiActiveStores')}
                value={data?.summary.totalActiveStores ?? 0}
              />
            </Card>
          </Col>
        </Row>

        {/* 搜前查重与筛选栏 */}
        <Card size="small" style={{ marginBottom: 16 }}>
          <Space wrap size="middle" style={{ width: '100%' }}>
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder={t('coverage.quickSearchPlaceholder')}
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
              style={{ width: 320 }}
            />
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={t('coverage.filterCollectionPoint')}
              value={filterCpId ?? undefined}
              onChange={(v) => setFilterCpId(v ?? null)}
              style={{ width: 240 }}
              options={(data?.collectionPoints || []).map((cp) => ({
                value: cp.id,
                label: `${cp.code} · ${cp.name}`,
              }))}
            />
            <Space>
              <Switch checked={onlyOverlapped} onChange={setOnlyOverlapped} />
              <Text>{t('coverage.onlyOverlapped')}</Text>
            </Space>
            <Button icon={<ReloadOutlined />} onClick={() => void fetchData()}>
              {t('common.refresh')}
            </Button>
          </Space>

          {quickSearchResult && (
            <div style={{ marginTop: 12 }}>
              {quickSearchResult.cps.length === 0 ? (
                <Alert
                  type="success"
                  showIcon
                  message={t('coverage.quickSearchFree', {
                    query: quickSearchResult.query,
                  })}
                />
              ) : quickSearchResult.cps.length === 1 ? (
                <Alert
                  type="info"
                  showIcon
                  message={t('coverage.quickSearchSingle', {
                    query: quickSearchResult.query,
                    cp: `${quickSearchResult.cps[0].code} ${quickSearchResult.cps[0].name}`,
                    count: quickSearchResult.totalCount,
                  })}
                />
              ) : (
                <Alert
                  type="error"
                  showIcon
                  message={t('coverage.quickSearchOverlap', {
                    query: quickSearchResult.query,
                    cpCount: quickSearchResult.cps.length,
                  })}
                />
              )}
            </div>
          )}
        </Card>

        {/* 左图右详情 */}
        <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
          <Col xs={24} xl={16}>
            <Card size="small" styles={{ body: { padding: 8 } }}>
              <ChinaRadiationMap
                collectionPoints={data?.collectionPoints || []}
                cities={data?.cities || []}
                links={data?.links || []}
                filterCpId={filterCpId}
                onlyOverlapped={onlyOverlapped}
                selectedCity={selectedCity}
                selectedCpId={selectedCpId}
                onSelectCity={handleSelectCity}
                onSelectCollectionPoint={handleSelectCp}
                height={560}
              />
            </Card>
          </Col>

          <Col xs={24} xl={8}>
            <Card
              size="small"
              title={t('coverage.detailPanelTitle')}
              extra={
                selectedCityObj || selectedCpObj ? (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => {
                      setSelectedCity(null);
                      setSelectedCpId(null);
                    }}
                  >
                    {t('coverage.clearSelection')}
                  </Button>
                ) : null
              }
              style={{ height: 576, overflowY: 'auto' }}
            >
              {selectedCityObj ? (
                <div>
                  <Space wrap style={{ marginBottom: 8 }}>
                    <Title level={5} style={{ margin: 0 }}>
                      {selectedCityObj.city}
                    </Title>
                    {selectedCityObj.province && (
                      <Tag>{selectedCityObj.province}</Tag>
                    )}
                    <Tag color={selectedCityObj.isOverlapped ? 'error' : 'success'}>
                      {selectedCityObj.isOverlapped
                        ? t('coverage.overlapTag')
                        : t('coverage.singleTag')}
                    </Tag>
                  </Space>
                  <div style={{ marginBottom: 12 }}>
                    <Text type="secondary">
                      {t('coverage.storeCountUnit', {
                        count: selectedCityObj.storeCount,
                      })}
                    </Text>
                  </div>

                  <Divider style={{ margin: '12px 0' }} />
                  <Text strong>{t('coverage.colOwnerCps')}</Text>
                  <div style={{ marginTop: 8 }}>
                    {selectedCityObj.collectionPoints.map((cp) => (
                      <Card
                        key={cp.id}
                        size="small"
                        style={{ marginBottom: 8, cursor: 'pointer' }}
                        onClick={() => handleSelectCp(cp.id)}
                      >
                        <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                          <Text strong>
                            {cp.code} · {cp.name}
                          </Text>
                          <Tag color="blue">
                            {t('coverage.storeCountUnit', { count: cp.storeCount })}
                          </Tag>
                        </Space>
                        <div style={{ marginTop: 6 }}>
                          <Space size={[4, 4]} wrap>
                            {cp.districts.map((d) => (
                              <Tag key={d.district}>
                                {d.district} ({d.storeCount})
                              </Tag>
                            ))}
                          </Space>
                        </div>
                      </Card>
                    ))}
                  </div>

                  <Divider style={{ margin: '12px 0' }} />
                  <Text strong>{t('coverage.districtsLabel')}</Text>
                  <div style={{ marginTop: 8 }}>
                    <Space size={[4, 4]} wrap>
                      {selectedCityObj.districts.map((d) => (
                        <Tag
                          key={d.district}
                          color={d.isOverlapped ? 'error' : 'default'}
                        >
                          {d.isOverlapped ? '⚠ ' : ''}
                          {d.district} ({d.storeCount})
                        </Tag>
                      ))}
                    </Space>
                  </div>
                </div>
              ) : selectedCpObj ? (
                <div>
                  <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
                    {selectedCpObj.code} · {selectedCpObj.name}
                  </Title>
                  <Space wrap style={{ marginBottom: 12 }}>
                    <Tag>{selectedCpObj.city || '-'}</Tag>
                    <Tag color="blue">
                      {t('coverage.storeCountUnit', {
                        count: selectedCpObj.totalStores,
                      })}
                    </Tag>
                    <Tag color="geekblue">
                      {t('coverage.cityCountUnit', {
                        count: selectedCpObj.coveredCitiesCount,
                      })}
                    </Tag>
                  </Space>
                  <Divider style={{ margin: '12px 0' }} />
                  {selectedCpObj.coveredCities.map((c) => (
                    <Card
                      key={c.city}
                      size="small"
                      style={{ marginBottom: 8, cursor: 'pointer' }}
                      onClick={() => handleSelectCity(c.city)}
                    >
                      <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                        <Space size={4}>
                          <Text strong>{c.city}</Text>
                          {c.isHomeCity && (
                            <Tag color="green">{t('coverage.homeCityTag')}</Tag>
                          )}
                          {c.isOverlapped && (
                            <Tag color="error">{t('coverage.overlapTag')}</Tag>
                          )}
                        </Space>
                        <Text>
                          {t('coverage.storeCountUnit', { count: c.storeCount })}
                        </Text>
                      </Space>
                      <div style={{ marginTop: 6 }}>
                        <Space size={[4, 4]} wrap>
                          {c.districts.map((d) => (
                            <Tag key={d.district}>
                              {d.district} ({d.storeCount})
                            </Tag>
                          ))}
                        </Space>
                      </div>
                    </Card>
                  ))}
                </div>
              ) : (
                <div>
                  <Text strong>{t('coverage.overlapAlertTitle')}</Text>
                  <div style={{ marginTop: 8, marginBottom: 16 }}>
                    {overlappedCities.length === 0 ? (
                      <Alert
                        type="success"
                        showIcon
                        message={t('coverage.noOverlapCities')}
                      />
                    ) : (
                      <Space size={[6, 6]} wrap>
                        {overlappedCities.map((c) => (
                          <Tag
                            key={c.city}
                            color="error"
                            style={{ cursor: 'pointer' }}
                            onClick={() => handleSelectCity(c.city)}
                          >
                            ⚠ {c.city} ({c.collectionPoints.length})
                          </Tag>
                        ))}
                      </Space>
                    )}
                  </div>

                  <Divider style={{ margin: '12px 0' }} />
                  <Text strong>{t('coverage.cpLegendTitle')}</Text>
                  <div style={{ marginTop: 8 }}>
                    {(data?.collectionPoints || []).length === 0 ? (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />
                    ) : (
                      data?.collectionPoints.map((cp) => (
                        <Card
                          key={cp.id}
                          size="small"
                          style={{ marginBottom: 8, cursor: 'pointer' }}
                          onClick={() => handleSelectCp(cp.id)}
                        >
                          <Space
                            style={{ width: '100%', justifyContent: 'space-between' }}
                          >
                            <div>
                              <Text strong>
                                {cp.code} · {cp.name}
                              </Text>
                              <div>
                                <Text type="secondary" style={{ fontSize: 12 }}>
                                  {cp.city || '-'}
                                </Text>
                              </div>
                            </div>
                            <Space size={4}>
                              <Tag color="blue">
                                {t('coverage.cityCountUnit', {
                                  count: cp.coveredCitiesCount,
                                })}
                              </Tag>
                              <Tag>
                                {t('coverage.storeCountUnit', {
                                  count: cp.totalStores,
                                })}
                              </Tag>
                            </Space>
                          </Space>
                        </Card>
                      ))
                    )}
                  </div>
                </div>
              )}
            </Card>
          </Col>
        </Row>

        {/* 底部三 Tab 清单 */}
        <Card size="small">
          <Tabs
            activeKey={activeTab}
            onChange={setActiveTab}
            items={[
              {
                key: 'cities',
                label: t('coverage.tabCities'),
                children: (
                  <Table
                    columns={cityColumns}
                    dataSource={filteredCities}
                    rowKey="city"
                    scroll={{ x: 960 }}
                    pagination={{
                      pageSize: 20,
                      showTotal: (total) => t('common.total', { count: total }),
                    }}
                    size="small"
                  />
                ),
              },
              {
                key: 'collectionPoints',
                label: t('coverage.tabCollectionPoints'),
                children: (
                  <Table
                    columns={cpColumns}
                    dataSource={data?.collectionPoints || []}
                    rowKey="id"
                    scroll={{ x: 1000 }}
                    pagination={{
                      pageSize: 20,
                      showTotal: (total) => t('common.total', { count: total }),
                    }}
                    size="small"
                  />
                ),
              },
              {
                key: 'duplicates',
                label: (
                  <Space size={6}>
                    <span>{t('coverage.tabDuplicates')}</span>
                    <Badge
                      count={data?.duplicateStores.totalGroups ?? 0}
                      showZero={false}
                    />
                  </Space>
                ),
                children:
                  (data?.duplicateStores.totalGroups ?? 0) === 0 ? (
                    <Alert
                      type="success"
                      showIcon
                      message={t('coverage.noDuplicates')}
                    />
                  ) : (
                    <Table
                      columns={dupColumns}
                      dataSource={data?.duplicateStores.groups || []}
                      rowKey={(r) => `${r.matchType}-${r.key}`}
                      scroll={{ x: 900 }}
                      pagination={{
                        pageSize: 20,
                        showTotal: (total) => t('common.total', { count: total }),
                      }}
                      size="small"
                    />
                  ),
              },
            ]}
          />
        </Card>
      </Spin>
    </div>
  );
}
