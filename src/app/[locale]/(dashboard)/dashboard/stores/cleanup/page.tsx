'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Card,
  Table,
  Button,
  Space,
  Typography,
  Select,
  Alert,
  Tag,
  Tooltip,
  App,
  Popconfirm,
  Row,
  Col,
  Statistic,
  Switch,
} from 'antd';
import {
  ClearOutlined,
  EnvironmentOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  SyncOutlined,
  ExclamationCircleOutlined,
  CarOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useTranslations } from 'next-intl';
import { isRoutePlanExhausted } from '@/lib/route-plan-constants';
import { isGeocodeExhausted } from '@/lib/geocode-constants';
import {
  BackgroundJobCard,
  isActiveBackgroundJob,
  type BackgroundJobRecord,
} from '@/components/jobs/BackgroundJobCard';
import type { ColumnsType } from 'antd/es/table';

const { Title, Text } = Typography;

interface CollectionPoint {
  id: string;
  code: string;
  name: string;
}

interface Store {
  id: string;
  code: string;
  name: string;
  address: string;
  province: string | null;
  city: string | null;
  district: string | null;
  longitude: number | null;
  latitude: number | null;
  estimatedTravelMinutes: number;
  routePlanFailCount?: number;
  routePlanLastError?: string | null;
  geocodeFailCount?: number;
  geocodeLastError?: string | null;
  status: 'ACTIVE' | 'DISABLED';
  disabledReason: string | null;
}

function getGeocodeDisplayStatus(
  store: Store
): 'success' | 'exhausted' | 'failed' | 'pending' | 'disabled' {
  if (store.status === 'DISABLED') return 'disabled';
  if (store.longitude && store.latitude) return 'success';
  if (isGeocodeExhausted(store)) return 'exhausted';
  if ((store.geocodeFailCount ?? 0) > 0 || store.geocodeLastError) return 'failed';
  return 'pending';
}

export default function StoreCleanupPage() {
  const t = useTranslations();
  const { message } = App.useApp();
  const [collectionPoints, setCollectionPoints] = useState<CollectionPoint[]>([]);
  const [selectedCollectionPoint, setSelectedCollectionPoint] = useState<string>('');
  const [stores, setStores] = useState<Store[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [latestJob, setLatestJob] = useState<BackgroundJobRecord | null>(null);
  const [hideSuccess, setHideSuccess] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);

  const fetchCollectionPoints = useCallback(async () => {
    try {
      const response = await fetch('/api/collection-points?all=true');
      const result = await response.json();
      if (response.ok) {
        setCollectionPoints(result.data);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchStores = useCallback(async () => {
    if (!selectedCollectionPoint) return;

    setLoading(true);
    try {
      const params = new URLSearchParams({
        collectionPointId: selectedCollectionPoint,
        pageSize: '9999',
        isVirtual: 'false',
      });
      const response = await fetch(`/api/stores?${params}`);
      const result = await response.json();

      if (response.ok) {
        setStores(result.data);
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [selectedCollectionPoint, t, message]);

  const fetchLatestJob = useCallback(async () => {
    if (!selectedCollectionPoint) return;
    try {
      const params = new URLSearchParams({
        collectionPointId: selectedCollectionPoint,
        type: 'STORE_GEOCODE',
        limit: '1',
      });
      const res = await fetch(`/api/background-jobs?${params}`);
      const result = await res.json();
      if (res.ok) {
        setLatestJob(result.data?.[0] ?? null);
      }
    } catch {
      // ignore
    }
  }, [selectedCollectionPoint]);

  useEffect(() => {
    fetchCollectionPoints();
  }, [fetchCollectionPoints]);

  useEffect(() => {
    if (selectedCollectionPoint) {
      fetchStores();
      fetchLatestJob();
    } else {
      setStores([]);
      setLatestJob(null);
    }
  }, [selectedCollectionPoint, fetchStores, fetchLatestJob]);

  // 轮询后台地理编码任务进度；任务结束时刷新门店列表
  const jobPollRef = useRef<NodeJS.Timeout | null>(null);
  const prevJobActiveRef = useRef(false);

  useEffect(() => {
    if (jobPollRef.current) {
      clearInterval(jobPollRef.current);
      jobPollRef.current = null;
    }

    const active = isActiveBackgroundJob(latestJob);
    if (prevJobActiveRef.current && !active && selectedCollectionPoint) {
      void fetchStores();
    }
    prevJobActiveRef.current = active;

    if (!active || !selectedCollectionPoint) return;

    jobPollRef.current = setInterval(() => {
      void fetchLatestJob();
    }, 3000);

    return () => {
      if (jobPollRef.current) {
        clearInterval(jobPollRef.current);
        jobPollRef.current = null;
      }
    };
  }, [latestJob, selectedCollectionPoint, fetchLatestJob, fetchStores]);

  // 启动后台地理编码任务
  const handleStartGeocode = async (retryExhausted = false) => {
    if (!selectedCollectionPoint) return;

    setSubmitting(true);
    try {
      const res = await fetch('/api/background-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'STORE_GEOCODE',
          collectionPointId: selectedCollectionPoint,
          retryExhausted,
        }),
      });
      const result = await res.json();

      if (res.ok) {
        if (result.nothingToDo) {
          message.info(t('storeCleanup.geocodeJobNothingToDo'));
        } else if (result.reused) {
          message.info(t('storeCleanup.geocodeJobReused'));
          setLatestJob(result.data);
        } else {
          message.success(t('storeCleanup.geocodeJobSubmitted'));
          setLatestJob(result.data);
          if (retryExhausted) {
            void fetchStores();
          }
        }
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setSubmitting(false);
    }
  };

  // 标记选中的失败/搁置正常门店为停用
  const handleMarkAsDisabled = async () => {
    const failedStores = stores.filter((s) => {
      if (!selectedRowKeys.includes(s.id)) return false;
      const status = getGeocodeDisplayStatus(s);
      return status === 'failed' || status === 'exhausted';
    });

    if (failedStores.length === 0) {
      message.warning(t('storeCleanup.selectFailedOrExhaustedStores'));
      return;
    }

    try {
      const response = await fetch('/api/stores/geocode', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeIds: failedStores.map((s) => s.id),
          status: 'DISABLED',
          disabledReason: t('storeCleanup.geocodeFailed'),
        }),
      });
      const result = await response.json();

      if (response.ok) {
        message.success(t('storeCleanup.markDisabledSuccess', { count: result.count }));
        setSelectedRowKeys([]);
        void fetchStores();
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    }
  };

  const activeStores = stores.filter((s) => s.status === 'ACTIVE');
  const stats = {
    total: stores.length,
    success: activeStores.filter((s) => s.longitude && s.latitude).length,
    failed: activeStores.filter((s) => getGeocodeDisplayStatus(s) === 'failed').length,
    exhausted: activeStores.filter((s) => getGeocodeDisplayStatus(s) === 'exhausted').length,
    pending: activeStores.filter((s) => getGeocodeDisplayStatus(s) === 'pending').length,
    disabled: stores.filter((s) => s.status === 'DISABLED').length,
    routePending: activeStores.filter(
      (s) =>
        s.longitude &&
        s.latitude &&
        s.estimatedTravelMinutes === 0 &&
        !isRoutePlanExhausted(s)
    ).length,
    routeExhausted: activeStores.filter(
      (s) => s.estimatedTravelMinutes === 0 && isRoutePlanExhausted(s)
    ).length,
  };

  const needGeocodeCount = stats.pending + stats.failed;
  const allGeocoded =
    activeStores.length > 0 &&
    needGeocodeCount === 0 &&
    stats.exhausted === 0;
  const jobActive = isActiveBackgroundJob(latestJob);

  const displayStores = hideSuccess
    ? stores.filter((s) => {
        const st = getGeocodeDisplayStatus(s);
        return st === 'pending' || st === 'failed' || st === 'exhausted';
      })
    : stores;

  const columns: ColumnsType<Store> = [
    {
      title: t('stores.code'),
      dataIndex: 'code',
      key: 'code',
      width: 150,
      fixed: 'left',
    },
    {
      title: t('stores.name'),
      dataIndex: 'name',
      key: 'name',
      width: 200,
      ellipsis: true,
    },
    {
      title: t('stores.address'),
      key: 'fullAddress',
      width: 280,
      ellipsis: true,
      render: (_, record) => (
        <span>
          {[record.province, record.city, record.district, record.address]
            .filter(Boolean)
            .join('')}
        </span>
      ),
    },
    {
      title: t('storeCleanup.coordinates'),
      key: 'coordinates',
      width: 190,
      render: (_, record) =>
        record.longitude && record.latitude ? (
          <Text type="success">
            <EnvironmentOutlined /> {record.longitude.toFixed(6)}, {record.latitude.toFixed(6)}
          </Text>
        ) : (
          <Text type="secondary">-</Text>
        ),
    },
    {
      title: t('storeCleanup.geocodeStatus'),
      key: 'geocodeStatus',
      width: 150,
      render: (_, record) => {
        const st = getGeocodeDisplayStatus(record);
        if (st === 'disabled') {
          return <Tag color="default">{t('status.disabled')}</Tag>;
        }
        if (st === 'success') {
          return (
            <Tag icon={<CheckCircleOutlined />} color="success">
              {t('storeCleanup.geocodeSuccess')}
            </Tag>
          );
        }
        if (st === 'exhausted') {
          return (
            <Tag icon={<CloseCircleOutlined />} color="error">
              {t('storeCleanup.geocodeExhausted')} ×{record.geocodeFailCount}
            </Tag>
          );
        }
        if (st === 'failed') {
          return (
            <Tag icon={<CloseCircleOutlined />} color="warning">
              {t('storeCleanup.geocodeFailedTag')} ×{record.geocodeFailCount || 1}
            </Tag>
          );
        }
        return (
          <Tag icon={<SyncOutlined />} color="default">
            {t('storeCleanup.geocodePending')}
          </Tag>
        );
      },
    },
    {
      title: t('storeCleanup.errorReason'),
      dataIndex: 'geocodeLastError',
      key: 'geocodeLastError',
      width: 220,
      ellipsis: true,
      render: (v) =>
        v ? (
          <Tooltip title={v}>
            <Text type="danger" ellipsis style={{ maxWidth: 200 }}>
              {v}
            </Text>
          </Tooltip>
        ) : (
          '-'
        ),
    },
    {
      title: t('storeCleanup.estimatedTime'),
      dataIndex: 'estimatedTravelMinutes',
      key: 'estimatedTravelMinutes',
      width: 130,
      render: (v, record) => {
        if (v) {
          return (
            <Text type="success">
              <CarOutlined /> {v} {t('storeCleanup.minutes')}
            </Text>
          );
        }
        if (isRoutePlanExhausted(record)) {
          return (
            <Tooltip title={record.routePlanLastError || ''}>
              <Tag color="error">
                {t('storeCleanup.routeExhausted')} ×{record.routePlanFailCount}
              </Tag>
            </Tooltip>
          );
        }
        if (record.status === 'ACTIVE' && record.longitude && record.latitude) {
          return <Tag color="default">{t('storeCleanup.routePending')}</Tag>;
        }
        return <Text type="secondary">-</Text>;
      },
    },
    {
      title: t('common.status'),
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (status) => (
        <Tag color={status === 'ACTIVE' ? 'success' : 'error'}>
          {status === 'ACTIVE' ? t('status.active') : t('status.disabled')}
        </Tag>
      ),
    },
  ];

  const rowSelection = {
    selectedRowKeys,
    onChange: (keys: React.Key[]) => setSelectedRowKeys(keys),
    getCheckboxProps: (record: Store) => {
      const st = getGeocodeDisplayStatus(record);
      return {
        disabled: st !== 'failed' && st !== 'exhausted',
      };
    },
  };

  return (
    <div>
      <Title level={4} style={{ marginBottom: 24 }}>
        <ClearOutlined style={{ marginRight: 8 }} />
        {t('storeCleanup.title')}
      </Title>

      <Card variant="borderless" style={{ marginBottom: 24 }}>
        <Alert
          message={t('storeCleanup.description')}
          description={t('storeCleanup.geocodeBackgroundDesc')}
          type="info"
          showIcon
          style={{ marginBottom: 24 }}
        />

        <Row gutter={24} style={{ marginBottom: 24 }}>
          <Col xs={24} md={8}>
            <div style={{ marginBottom: 8 }}>
              <Text strong>{t('storeCleanup.selectCollectionPoint')}</Text>
              <span style={{ color: 'red' }}> *</span>
            </div>
            <Select
              placeholder={t('storeCleanup.selectCollectionPointPlaceholder')}
              value={selectedCollectionPoint || undefined}
              onChange={(v) => {
                setSelectedCollectionPoint(v);
                setSelectedRowKeys([]);
              }}
              style={{ width: '100%' }}
              options={collectionPoints.map((cp) => ({
                value: cp.id,
                label: `${cp.name} (${cp.code})`,
              }))}
            />
          </Col>
          <Col xs={24} md={16}>
            {selectedCollectionPoint && (
              <Space style={{ marginTop: 28 }} wrap>
                <Button
                  type="primary"
                  icon={<EnvironmentOutlined />}
                  onClick={() => handleStartGeocode(false)}
                  loading={submitting}
                  disabled={jobActive || needGeocodeCount === 0}
                >
                  {allGeocoded
                    ? t('storeCleanup.allGeocoded')
                    : t('storeCleanup.startBackgroundGeocode')}
                </Button>
                {stats.exhausted > 0 && (
                  <Button
                    icon={<ReloadOutlined />}
                    onClick={() => handleStartGeocode(true)}
                    loading={submitting}
                    disabled={jobActive}
                  >
                    {t('storeCleanup.retryExhausted', { count: stats.exhausted })}
                  </Button>
                )}
                <Popconfirm
                  title={t('storeCleanup.markDisabledConfirm')}
                  onConfirm={handleMarkAsDisabled}
                  disabled={selectedRowKeys.length === 0}
                  destroyOnHidden
                >
                  <Button
                    danger
                    icon={<ExclamationCircleOutlined />}
                    disabled={selectedRowKeys.length === 0}
                  >
                    {t('storeCleanup.markAsDisabled', { count: selectedRowKeys.length })}
                  </Button>
                </Popconfirm>
                <Button
                  icon={<ReloadOutlined />}
                  onClick={() => {
                    void fetchStores();
                    void fetchLatestJob();
                  }}
                >
                  {t('common.refresh')}
                </Button>
                <Switch
                  checked={hideSuccess}
                  onChange={setHideSuccess}
                  checkedChildren={t('storeCleanup.showPendingFailedExhausted')}
                  unCheckedChildren={t('storeCleanup.showAll')}
                />
              </Space>
            )}
          </Col>
        </Row>

        {latestJob && (
          <BackgroundJobCard
            job={latestJob}
            onUpdated={setLatestJob}
            style={{ marginBottom: 24 }}
          />
        )}

        {allGeocoded && !jobActive && (
          <Alert
            message={t('storeCleanup.allGeocodedMessage')}
            description={t('storeCleanup.allGeocodedDesc')}
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            style={{ marginBottom: 24 }}
          />
        )}

        {selectedCollectionPoint && stores.length > 0 && (
          <>
            <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
              <Col xs={12} sm={8} md={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.totalStores')}
                    value={stats.total}
                  />
                </Card>
              </Col>
              <Col xs={12} sm={8} md={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.geocodeSuccess')}
                    value={stats.success}
                    valueStyle={{ color: '#3f8600' }}
                    prefix={<CheckCircleOutlined />}
                  />
                </Card>
              </Col>
              <Col xs={12} sm={8} md={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.geocodeFailedCount')}
                    value={stats.failed + stats.exhausted}
                    valueStyle={{ color: '#cf1322' }}
                    prefix={<CloseCircleOutlined />}
                  />
                  {stats.exhausted > 0 && (
                    <Text type="danger" style={{ fontSize: 12 }}>
                      {t('storeCleanup.geocodeExhaustedCount', {
                        count: stats.exhausted,
                      })}
                    </Text>
                  )}
                </Card>
              </Col>
              <Col xs={12} sm={8} md={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.geocodePending')}
                    value={stats.pending}
                    valueStyle={{ color: '#faad14' }}
                    prefix={<SyncOutlined />}
                  />
                </Card>
              </Col>
              <Col xs={12} sm={8} md={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.routePendingCount')}
                    value={stats.routePending}
                    valueStyle={{ color: '#1890ff' }}
                    prefix={
                      stats.routePending > 0 ? <SyncOutlined spin /> : <CarOutlined />
                    }
                  />
                  {stats.routeExhausted > 0 && (
                    <Text type="danger" style={{ fontSize: 12 }}>
                      {t('storeCleanup.routeExhaustedCount', {
                        count: stats.routeExhausted,
                      })}
                    </Text>
                  )}
                </Card>
              </Col>
              <Col xs={12} sm={8} md={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.disabledCount')}
                    value={stats.disabled}
                    valueStyle={{ color: '#8c8c8c' }}
                  />
                </Card>
              </Col>
            </Row>

            <Table
              columns={columns}
              dataSource={displayStores}
              rowKey="id"
              loading={loading}
              rowSelection={rowSelection}
              scroll={{ x: 1450, y: 500 }}
              pagination={{
                pageSize: 50,
                showTotal: (total) => t('common.total', { count: total }),
              }}
              size="small"
            />
          </>
        )}

        {selectedCollectionPoint && stores.length === 0 && !loading && (
          <Alert
            message={t('storeCleanup.noStores')}
            description={t('storeCleanup.noStoresDesc')}
            type="warning"
            showIcon
          />
        )}
      </Card>
    </div>
  );
}
