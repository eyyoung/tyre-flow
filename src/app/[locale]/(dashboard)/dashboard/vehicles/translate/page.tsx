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
  App,
  Popconfirm,
  Row,
  Col,
  Statistic,
  Switch,
} from 'antd';
import {
  TranslationOutlined,
  CheckCircleOutlined,
  SyncOutlined,
  DeleteOutlined,
  ReloadOutlined,
  CarOutlined,
} from '@ant-design/icons';
import { useTranslations } from 'next-intl';
import type { ColumnsType } from 'antd/es/table';
import {
  BackgroundJobCard,
  isActiveBackgroundJob,
  type BackgroundJobRecord,
} from '@/components/jobs/BackgroundJobCard';

const { Title, Text } = Typography;

interface CollectionPoint {
  id: string;
  code: string;
  name: string;
}

interface TranslationCache {
  en?: string;
  [locale: string]: string | undefined;
}

interface Vehicle {
  id: string;
  plateNumber: string;
  type: 'COLLECTION' | 'TRANSFER';
  driverName: string | null;
  driverNameTranslations: TranslationCache | null;
  driverPhone: string | null;
  translateStatus?: 'pending' | 'translated';
}

export default function VehicleTranslatePage() {
  const t = useTranslations();
  const { message } = App.useApp();
  const [collectionPoints, setCollectionPoints] = useState<CollectionPoint[]>([]);
  const [selectedCollectionPoint, setSelectedCollectionPoint] = useState<string>('');
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [latestJob, setLatestJob] = useState<BackgroundJobRecord | null>(null);
  const [showPendingOnly, setShowPendingOnly] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [targetLanguage, setTargetLanguage] = useState<string>('en');
  const [stats, setStats] = useState({ total: 0, translated: 0, pending: 0 });

  const targetLanguages = [
    { value: 'en', label: 'English' },
    { value: 'fr', label: 'Français' },
    { value: 'de', label: 'Deutsch' },
    { value: 'es', label: 'Español' },
  ];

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

  const fetchVehicles = useCallback(async () => {
    if (!selectedCollectionPoint) return;

    setLoading(true);
    try {
      const params = new URLSearchParams({
        collectionPointId: selectedCollectionPoint,
        pageSize: '9999',
        targetLanguage,
        status: showPendingOnly ? 'pending' : '',
      });
      const response = await fetch(`/api/vehicles/translate?${params}`);
      const result = await response.json();

      if (response.ok) {
        const vehiclesWithStatus = result.data.map((vehicle: Vehicle) => ({
          ...vehicle,
          translateStatus: vehicle.driverNameTranslations?.[targetLanguage]?.trim()
            ? 'translated'
            : 'pending',
        }));
        setVehicles(vehiclesWithStatus);
        setStats(result.stats || { total: 0, translated: 0, pending: 0 });
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [selectedCollectionPoint, showPendingOnly, targetLanguage, t, message]);

  const fetchLatestJob = useCallback(async () => {
    if (!selectedCollectionPoint) return;
    try {
      const params = new URLSearchParams({
        collectionPointId: selectedCollectionPoint,
        type: 'VEHICLE_TRANSLATE',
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
      fetchVehicles();
      fetchLatestJob();
    } else {
      setVehicles([]);
      setLatestJob(null);
      setStats({ total: 0, translated: 0, pending: 0 });
    }
  }, [selectedCollectionPoint, fetchVehicles, fetchLatestJob]);

  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const prevActiveRef = useRef(false);

  useEffect(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }

    const active = isActiveBackgroundJob(latestJob);
    if (prevActiveRef.current && !active && selectedCollectionPoint) {
      void fetchVehicles();
    }
    prevActiveRef.current = active;

    if (!active || !selectedCollectionPoint) return;

    pollRef.current = setInterval(() => {
      void fetchLatestJob();
    }, 3000);

    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [latestJob, selectedCollectionPoint, fetchLatestJob, fetchVehicles]);

  const hasTranslation = (vehicle: Vehicle) =>
    Boolean(vehicle.driverNameTranslations?.[targetLanguage]?.trim());

  const getTranslation = (vehicle: Vehicle) =>
    vehicle.driverNameTranslations?.[targetLanguage] || '';

  const handleTranslate = async () => {
    if (!selectedCollectionPoint) return;

    const targetIds =
      selectedRowKeys.length > 0 ? (selectedRowKeys as string[]) : undefined;

    setSubmitting(true);
    try {
      const response = await fetch('/api/background-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'VEHICLE_TRANSLATE',
          collectionPointId: selectedCollectionPoint,
          targetLanguage,
          targetIds,
        }),
      });
      const result = await response.json();

      if (response.ok) {
        if (result.nothingToDo) {
          message.info(t('vehicleTranslate.noVehiclesNeedTranslate'));
        } else if (result.reused) {
          message.info(t('backgroundJobs.jobReused'));
          setLatestJob(result.data);
        } else {
          message.success(t('backgroundJobs.jobSubmitted'));
          setLatestJob(result.data);
          setSelectedRowKeys([]);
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

  const handleClearTranslations = async () => {
    if (selectedRowKeys.length === 0) {
      message.warning(t('common.selectAtLeastOne'));
      return;
    }

    try {
      const response = await fetch('/api/vehicles/translate', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicleIds: selectedRowKeys,
          targetLanguage,
        }),
      });
      const result = await response.json();

      if (response.ok) {
        message.success(
          t('vehicleTranslate.clearTranslationsSuccess', { count: result.count })
        );
        setSelectedRowKeys([]);
        void fetchVehicles();
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    }
  };

  const displayVehicles = showPendingOnly
    ? vehicles.filter((v) => v.translateStatus === 'pending')
    : vehicles;

  const columns: ColumnsType<Vehicle> = [
    {
      title: t('vehicles.plateNumber'),
      dataIndex: 'plateNumber',
      key: 'plateNumber',
      width: 120,
      fixed: 'left',
    },
    {
      title: t('vehicles.type'),
      dataIndex: 'type',
      key: 'type',
      width: 180,
      render: (type) => (
        <Tag color={type === 'COLLECTION' ? 'blue' : 'green'}>
          {type === 'COLLECTION'
            ? t('vehicles.typeCollection')
            : t('vehicles.typeTransfer')}
        </Tag>
      ),
    },
    {
      title: t('vehicleTranslate.fields.driverName'),
      key: 'driverName',
      width: 220,
      render: (_, record) => (
        <div>
          <div>
            <Text strong>{t('vehicleTranslate.original')}:</Text>{' '}
            {record.driverName || '-'}
          </div>
          {hasTranslation(record) && (
            <div style={{ marginTop: 4 }}>
              <Text type="success">{t('vehicleTranslate.translated')}:</Text>{' '}
              <Text type="success">{getTranslation(record)}</Text>
            </div>
          )}
        </div>
      ),
    },
    {
      title: t('vehicles.driverPhone'),
      dataIndex: 'driverPhone',
      key: 'driverPhone',
      width: 130,
      render: (v) => v || '-',
    },
    {
      title: t('vehicleTranslate.translateStatus'),
      key: 'translateStatus',
      width: 120,
      render: (_, record) =>
        record.translateStatus === 'translated' ? (
          <Tag icon={<CheckCircleOutlined />} color="success">
            {t('vehicleTranslate.statusTranslated')}
          </Tag>
        ) : (
          <Tag icon={<SyncOutlined />} color="default">
            {t('vehicleTranslate.statusPending')}
          </Tag>
        ),
    },
  ];

  const rowSelection = {
    selectedRowKeys,
    onChange: (keys: React.Key[]) => setSelectedRowKeys(keys),
  };

  const allTranslated = stats.total > 0 && stats.pending === 0;
  const jobActive = isActiveBackgroundJob(latestJob);

  return (
    <div>
      <Title level={4} style={{ marginBottom: 24 }}>
        <CarOutlined style={{ marginRight: 8 }} />
        {t('vehicleTranslate.title')}
      </Title>

      <Card variant="borderless" style={{ marginBottom: 24 }}>
        <Alert
          message={t('vehicleTranslate.description')}
          description={t('vehicleTranslate.descriptionDetail')}
          type="info"
          showIcon
          style={{ marginBottom: 24 }}
        />

        <Row gutter={24} style={{ marginBottom: 24 }}>
          <Col xs={24} md={6}>
            <div style={{ marginBottom: 8 }}>
              <Text strong>{t('vehicleTranslate.selectCollectionPoint')}</Text>
              <span style={{ color: 'red' }}> *</span>
            </div>
            <Select
              placeholder={t('vehicleTranslate.selectCollectionPointPlaceholder')}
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
          <Col xs={24} md={4}>
            <div style={{ marginBottom: 8 }}>
              <Text strong>{t('vehicleTranslate.targetLanguage')}</Text>
            </div>
            <Select
              value={targetLanguage}
              onChange={setTargetLanguage}
              style={{ width: '100%' }}
              options={targetLanguages}
            />
          </Col>
          <Col xs={24} md={14}>
            {selectedCollectionPoint && (
              <Space style={{ marginTop: 28 }} wrap>
                <Button
                  type="primary"
                  icon={<TranslationOutlined />}
                  onClick={handleTranslate}
                  loading={submitting}
                  disabled={jobActive || (allTranslated && selectedRowKeys.length === 0)}
                >
                  {selectedRowKeys.length > 0
                    ? t('vehicleTranslate.translateSelected', {
                        count: selectedRowKeys.length,
                      })
                    : allTranslated
                    ? t('vehicleTranslate.translateComplete')
                    : t('vehicleTranslate.translateAll')}
                </Button>
                <Popconfirm
                  title={t('vehicleTranslate.clearTranslationsConfirm')}
                  onConfirm={handleClearTranslations}
                  disabled={selectedRowKeys.length === 0}
                  destroyOnHidden
                >
                  <Button
                    danger
                    icon={<DeleteOutlined />}
                    disabled={selectedRowKeys.length === 0}
                  >
                    {t('vehicleTranslate.clearTranslations')}
                    {selectedRowKeys.length > 0 && ` (${selectedRowKeys.length})`}
                  </Button>
                </Popconfirm>
                <Button
                  icon={<ReloadOutlined />}
                  onClick={() => {
                    void fetchVehicles();
                    void fetchLatestJob();
                  }}
                >
                  {t('common.refresh')}
                </Button>
                <Switch
                  checked={showPendingOnly}
                  onChange={setShowPendingOnly}
                  checkedChildren={t('vehicleTranslate.showPendingOnly')}
                  unCheckedChildren={t('vehicleTranslate.showAll')}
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

        {allTranslated && !jobActive && selectedCollectionPoint && vehicles.length > 0 && (
          <Alert
            message={t('vehicleTranslate.translateComplete')}
            description={t('vehicleTranslate.translateSuccess', {
              count: stats.translated,
            })}
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            style={{ marginBottom: 24 }}
          />
        )}

        {selectedCollectionPoint && vehicles.length > 0 && (
          <>
            <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
              <Col xs={12} sm={8}>
                <Card size="small">
                  <Statistic
                    title={t('vehicleTranslate.totalVehicles')}
                    value={stats.total}
                  />
                </Card>
              </Col>
              <Col xs={12} sm={8}>
                <Card size="small">
                  <Statistic
                    title={t('vehicleTranslate.translatedCount')}
                    value={stats.translated}
                    valueStyle={{ color: '#3f8600' }}
                    prefix={<CheckCircleOutlined />}
                  />
                </Card>
              </Col>
              <Col xs={12} sm={8}>
                <Card size="small">
                  <Statistic
                    title={t('vehicleTranslate.pendingCount')}
                    value={stats.pending}
                    valueStyle={{ color: '#faad14' }}
                    prefix={<SyncOutlined />}
                  />
                </Card>
              </Col>
            </Row>

            <Table
              columns={columns}
              dataSource={displayVehicles}
              rowKey="id"
              loading={loading}
              rowSelection={rowSelection}
              scroll={{ x: 900, y: 500 }}
              pagination={{
                pageSize: 50,
                showTotal: (total) => t('common.total', { count: total }),
              }}
              size="small"
            />
          </>
        )}

        {selectedCollectionPoint && vehicles.length === 0 && !loading && (
          <Alert
            message={t('vehicleTranslate.noVehicles')}
            description={t('vehicleTranslate.noVehiclesDesc')}
            type="warning"
            showIcon
          />
        )}
      </Card>
    </div>
  );
}
