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
  Progress,
  Popconfirm,
  Descriptions,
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
} from '@ant-design/icons';
import { useTranslations } from 'next-intl';
import { isRoutePlanExhausted } from '@/lib/route-plan-constants';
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
  status: 'ACTIVE' | 'DISABLED';
  disabledReason: string | null;
  geocodeStatus?: 'pending' | 'success' | 'failed';
  geocodeError?: string;
  routeStatus?: 'pending' | 'success' | 'failed';
  routeError?: string;
}

interface GeocodeResult {
  storeId: string;
  success: boolean;
  longitude?: number;
  latitude?: number;
  error?: string;
}

export default function StoreCleanupPage() {
  const t = useTranslations();
  const { message, modal } = App.useApp();
  const [collectionPoints, setCollectionPoints] = useState<CollectionPoint[]>([]);
  const [selectedCollectionPoint, setSelectedCollectionPoint] = useState<string>('');
  const [stores, setStores] = useState<Store[]>([]);
  const [loading, setLoading] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [hideSuccess, setHideSuccess] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);

  // 获取收集点列表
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

  // 获取门店列表
  const fetchStores = useCallback(async () => {
    if (!selectedCollectionPoint) return;
    
    setLoading(true);
    try {
      const params = new URLSearchParams({
        collectionPointId: selectedCollectionPoint,
        pageSize: '9999', // 获取所有门店
        isVirtual: 'false', // 只获取非虚拟门店（导入的真实数据）
      });

      const response = await fetch(`/api/stores?${params}`);
      const result = await response.json();

      if (response.ok) {
        // 标记门店的地理编码状态
        const storesWithStatus = result.data.map((store: Store) => ({
          ...store,
          geocodeStatus: store.longitude && store.latitude ? 'success' : 'pending',
        }));
        setStores(storesWithStatus);
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [selectedCollectionPoint, t, message]);

  useEffect(() => {
    fetchCollectionPoints();
  }, [fetchCollectionPoints]);

  useEffect(() => {
    if (selectedCollectionPoint) {
      fetchStores();
    } else {
      setStores([]);
    }
  }, [selectedCollectionPoint, fetchStores]);

  // 自动刷新：当有待路径规划的门店时，每 5 秒刷新一次数据
  const autoRefreshRef = useRef<NodeJS.Timeout | null>(null);
  
  useEffect(() => {
    // 清除之前的定时器
    if (autoRefreshRef.current) {
      clearInterval(autoRefreshRef.current);
      autoRefreshRef.current = null;
    }

    if (!selectedCollectionPoint) return;

    // 静默刷新函数
    const silentRefresh = async () => {
      try {
        const res = await fetch(`/api/stores?${new URLSearchParams({
          collectionPointId: selectedCollectionPoint,
          pageSize: '9999',
          isVirtual: 'false',
        })}`);
        const result = await res.json();
        if (result.data) {
          const storesWithStatus = result.data.map((store: Store) => ({
            ...store,
            geocodeStatus: store.longitude && store.latitude ? 'success' : 'pending',
          }));
          
          // 检查是否还有待规划的门店（失败次数到上限的门店调度器不会再处理，不算待规划）
          const stillPending = storesWithStatus.some((s: Store) =>
            s.geocodeStatus === 'success' &&
            s.longitude &&
            s.latitude &&
            s.estimatedTravelMinutes === 0 &&
            !isRoutePlanExhausted(s)
          );
          
          setStores(storesWithStatus);
          
          // 如果没有待规划的了，停止自动刷新
          if (!stillPending && autoRefreshRef.current) {
            clearInterval(autoRefreshRef.current);
            autoRefreshRef.current = null;
          }
        }
      } catch {
        // 静默失败
      }
    };

    // 设置定时器，每 5 秒刷新一次
    autoRefreshRef.current = setInterval(silentRefresh, 5000);

    return () => {
      if (autoRefreshRef.current) {
        clearInterval(autoRefreshRef.current);
        autoRefreshRef.current = null;
      }
    };
  }, [selectedCollectionPoint]);

  // 执行地理编码
  const handleGeocode = async () => {
    const pendingStores = stores.filter(s => s.geocodeStatus === 'pending' || s.geocodeStatus === 'failed');
    
    if (pendingStores.length === 0) {
      message.info(t('storeCleanup.noStoresNeedGeocode'));
      return;
    }

    setGeocoding(true);
    setProgress(0);

    const batchSize = 5; // 每批处理5个（避免超过高德API QPS限制）
    const batches = [];
    for (let i = 0; i < pendingStores.length; i += batchSize) {
      batches.push(pendingStores.slice(i, i + batchSize));
    }

    let processedCount = 0;
    const updatedStores = [...stores];

    for (const batch of batches) {
      try {
        const response = await fetch('/api/stores/geocode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            stores: batch.map(s => ({
              id: s.id,
              address: [s.province, s.city, s.district, s.address].filter(Boolean).join(''),
            })),
          }),
        });

        const result = await response.json();

        if (response.ok) {
          // 更新门店状态
          result.results.forEach((r: GeocodeResult) => {
            const index = updatedStores.findIndex(s => s.id === r.storeId);
            if (index !== -1) {
              updatedStores[index] = {
                ...updatedStores[index],
                geocodeStatus: r.success ? 'success' : 'failed',
                longitude: r.longitude || null,
                latitude: r.latitude || null,
                geocodeError: r.error,
                // 与服务端一致：坐标更新后旧行程和失败计数作废，等待调度器重新规划
                ...(r.success
                  ? { estimatedTravelMinutes: 0, routePlanFailCount: 0, routePlanLastError: null }
                  : {}),
              };
            }
          });
        }
      } catch {
        // 标记当前批次为失败
        batch.forEach(store => {
          const index = updatedStores.findIndex(s => s.id === store.id);
          if (index !== -1) {
            updatedStores[index] = {
              ...updatedStores[index],
              geocodeStatus: 'failed',
              geocodeError: t('storeCleanup.networkError'),
            };
          }
        });
      }

      processedCount += batch.length;
      setProgress(Math.round((processedCount / pendingStores.length) * 100));
      setStores([...updatedStores]);

      // 添加延迟，避免请求过快（高德免费API限制约3QPS）
      if (batches.indexOf(batch) < batches.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }

    setGeocoding(false);
    message.success(t('storeCleanup.geocodeComplete'));
  };

  // 标记选中的失败门店为停用
  const handleMarkAsDisabled = async () => {
    const failedStores = stores.filter(
      s => selectedRowKeys.includes(s.id) && s.geocodeStatus === 'failed'
    );

    if (failedStores.length === 0) {
      message.warning(t('storeCleanup.selectFailedStores'));
      return;
    }

    try {
      const response = await fetch('/api/stores/geocode', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeIds: failedStores.map(s => s.id),
          status: 'DISABLED',
          disabledReason: t('storeCleanup.geocodeFailed'),
        }),
      });

      const result = await response.json();

      if (response.ok) {
        message.success(t('storeCleanup.markDisabledSuccess', { count: result.count }));
        // 更新本地状态
        const updatedStores = stores.map(s => {
          if (failedStores.find(f => f.id === s.id)) {
            return { ...s, status: 'DISABLED' as const, disabledReason: t('storeCleanup.geocodeFailed') };
          }
          return s;
        });
        setStores(updatedStores);
        setSelectedRowKeys([]);
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    }
  };

  // 统计数据
  const stats = {
    total: stores.length,
    success: stores.filter(s => s.geocodeStatus === 'success').length,
    failed: stores.filter(s => s.geocodeStatus === 'failed').length,
    pending: stores.filter(s => s.geocodeStatus === 'pending').length,
    disabled: stores.filter(s => s.status === 'DISABLED').length,
    // 待路径规划：已有坐标但行程为0、且失败次数未到上限的门店
    routePending: stores.filter(s =>
      s.geocodeStatus === 'success' &&
      s.longitude &&
      s.latitude &&
      s.estimatedTravelMinutes === 0 &&
      !isRoutePlanExhausted(s)
    ).length,
    // 路径规划失败次数到上限、需要重新地理编码或人工处理的门店
    routeExhausted: stores.filter(s =>
      s.estimatedTravelMinutes === 0 && isRoutePlanExhausted(s)
    ).length,
  };

  // 是否所有门店都已经有坐标（无需编码）
  const allGeocoded = stats.total > 0 && stats.pending === 0 && stats.failed === 0;

  // 过滤显示的数据
  const displayStores = hideSuccess
    ? stores.filter(s => s.geocodeStatus === 'failed' || s.geocodeStatus === 'pending')
    : stores;

  // 表格列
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
      width: 300,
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
      width: 200,
      render: (_, record) => (
        record.longitude && record.latitude ? (
          <Text type="success">
            <EnvironmentOutlined /> {record.longitude.toFixed(6)}, {record.latitude.toFixed(6)}
          </Text>
        ) : (
          <Text type="secondary">-</Text>
        )
      ),
    },
    {
      title: t('storeCleanup.geocodeStatus'),
      key: 'geocodeStatus',
      width: 120,
      render: (_, record) => {
        if (record.geocodeStatus === 'success') {
          return <Tag icon={<CheckCircleOutlined />} color="success">{t('storeCleanup.geocodeSuccess')}</Tag>;
        }
        if (record.geocodeStatus === 'failed') {
          return (
            <Tag icon={<CloseCircleOutlined />} color="error">
              {t('storeCleanup.geocodeFailedTag')}
            </Tag>
          );
        }
        return <Tag icon={<SyncOutlined />} color="default">{t('storeCleanup.geocodePending')}</Tag>;
      },
    },
    {
      title: t('storeCleanup.errorReason'),
      dataIndex: 'geocodeError',
      key: 'geocodeError',
      width: 200,
      ellipsis: true,
      render: (v) => v || '-',
    },
    {
      title: t('storeCleanup.estimatedTime'),
      dataIndex: 'estimatedTravelMinutes',
      key: 'estimatedTravelMinutes',
      width: 120,
      render: (v, record) => {
        if (record.routeStatus === 'success' || v) {
          return <Text type="success"><CarOutlined /> {v} {t('storeCleanup.minutes')}</Text>;
        }
        if (record.routeStatus === 'failed') {
          return <Text type="danger">{record.routeError || '-'}</Text>;
        }
        if (isRoutePlanExhausted(record)) {
          // 自动规划连续失败到上限，调度器不再重试；重新地理编码会清零计数
          return (
            <Tooltip title={record.routePlanLastError || ''}>
              <Tag color="error">
                {t('storeCleanup.routeExhausted')} ×{record.routePlanFailCount}
              </Tag>
            </Tooltip>
          );
        }
        if (record.geocodeStatus === 'success') {
          return <Tag color="default">{t('storeCleanup.routePending')}</Tag>;
        }
        return <Text type="secondary">-</Text>;
      },
    },
    {
      title: t('common.status'),
      dataIndex: 'status',
      key: 'status',
      width: 100,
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
    getCheckboxProps: (record: Store) => ({
      disabled: record.geocodeStatus !== 'failed',
    }),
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
          description={t('storeCleanup.descriptionDetail')}
          type="info"
          showIcon
          style={{ marginBottom: 24 }}
        />

        <Row gutter={24} style={{ marginBottom: 24 }}>
          <Col span={8}>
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
          <Col span={16}>
            {selectedCollectionPoint && (
              <Space style={{ marginTop: 28 }}>
                <Button
                  type="primary"
                  icon={<EnvironmentOutlined />}
                  onClick={handleGeocode}
                  loading={geocoding}
                  disabled={allGeocoded}
                >
                  {allGeocoded ? t('storeCleanup.allGeocoded') : t('storeCleanup.startGeocode')}
                </Button>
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
                <Switch
                  checked={hideSuccess}
                  onChange={setHideSuccess}
                  checkedChildren={t('storeCleanup.showPendingAndFailed')}
                  unCheckedChildren={t('storeCleanup.showAll')}
                />
              </Space>
            )}
          </Col>
        </Row>

        {geocoding && (
          <Progress
            percent={progress}
            status="active"
            format={() => t('storeCleanup.geocodingProgress')}
            style={{ marginBottom: 24 }}
          />
        )}

        {allGeocoded && !geocoding && (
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
            <Row gutter={16} style={{ marginBottom: 24 }}>
              <Col span={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.totalStores')}
                    value={stats.total}
                  />
                </Card>
              </Col>
              <Col span={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.geocodeSuccess')}
                    value={stats.success}
                    valueStyle={{ color: '#3f8600' }}
                    prefix={<CheckCircleOutlined />}
                  />
                </Card>
              </Col>
              <Col span={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.geocodeFailedCount')}
                    value={stats.failed}
                    valueStyle={{ color: '#cf1322' }}
                    prefix={<CloseCircleOutlined />}
                  />
                </Card>
              </Col>
              <Col span={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.geocodePending')}
                    value={stats.pending}
                    valueStyle={{ color: '#faad14' }}
                    prefix={<SyncOutlined />}
                  />
                </Card>
              </Col>
              <Col span={4}>
                <Card size="small">
                  <Statistic
                    title={t('storeCleanup.routePendingCount')}
                    value={stats.routePending}
                    valueStyle={{ color: '#1890ff' }}
                    prefix={stats.routePending > 0 ? <SyncOutlined spin /> : <CarOutlined />}
                  />
                  {stats.routeExhausted > 0 && (
                    <Text type="danger" style={{ fontSize: 12 }}>
                      {t('storeCleanup.routeExhaustedCount', { count: stats.routeExhausted })}
                    </Text>
                  )}
                </Card>
              </Col>
              <Col span={4}>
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
              scroll={{ x: 1400, y: 500 }}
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

