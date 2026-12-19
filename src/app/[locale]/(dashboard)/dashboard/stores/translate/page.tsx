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
  Tooltip,
} from 'antd';
import {
  TranslationOutlined,
  CheckCircleOutlined,
  SyncOutlined,
  DeleteOutlined,
  ReloadOutlined,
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

interface Store {
  id: string;
  code: string;
  name: string;
  nameTranslations: TranslationCache | null;
  address: string;
  addressTranslations: TranslationCache | null;
  legalPerson: string | null;
  legalPersonTranslations: TranslationCache | null;
  province: string | null;
  city: string | null;
  district: string | null;
  translateStatus?: 'pending' | 'translated';
}

function storeHasFullTranslation(store: Store, lang: string): boolean {
  const hasVal = (cache: TranslationCache | null) =>
    Boolean(cache?.[lang] && cache[lang]!.trim() !== '');
  if (store.name.trim() && !hasVal(store.nameTranslations)) return false;
  const fullAddress = [store.province, store.city, store.district, store.address]
    .filter(Boolean)
    .join('');
  if (fullAddress.trim() && !hasVal(store.addressTranslations)) return false;
  if (store.legalPerson?.trim() && !hasVal(store.legalPersonTranslations)) return false;
  return true;
}

export default function StoreTranslatePage() {
  const t = useTranslations();
  const { message } = App.useApp();
  const [collectionPoints, setCollectionPoints] = useState<CollectionPoint[]>([]);
  const [selectedCollectionPoint, setSelectedCollectionPoint] = useState<string>('');
  const [stores, setStores] = useState<Store[]>([]);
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

  const fetchStores = useCallback(async () => {
    if (!selectedCollectionPoint) return;

    setLoading(true);
    try {
      const params = new URLSearchParams({
        collectionPointId: selectedCollectionPoint,
        pageSize: '9999',
        targetLanguage,
        status: showPendingOnly ? 'pending' : '',
      });
      const response = await fetch(`/api/stores/translate?${params}`);
      const result = await response.json();

      if (response.ok) {
        const storesWithStatus = result.data.map((store: Store) => ({
          ...store,
          translateStatus: storeHasFullTranslation(store, targetLanguage)
            ? 'translated'
            : 'pending',
        }));
        setStores(storesWithStatus);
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
        type: 'STORE_TRANSLATE',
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
      setStats({ total: 0, translated: 0, pending: 0 });
    }
  }, [selectedCollectionPoint, fetchStores, fetchLatestJob]);

  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const prevActiveRef = useRef(false);

  useEffect(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }

    const active = isActiveBackgroundJob(latestJob);
    if (prevActiveRef.current && !active && selectedCollectionPoint) {
      void fetchStores();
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
  }, [latestJob, selectedCollectionPoint, fetchLatestJob, fetchStores]);

  const hasTranslation = (store: Store, field: 'name' | 'address' | 'legalPerson') => {
    const translationsField = `${field}Translations` as keyof Store;
    const translations = store[translationsField] as TranslationCache | null;
    return Boolean(translations?.[targetLanguage]);
  };

  const getTranslation = (store: Store, field: 'name' | 'address' | 'legalPerson') => {
    const translationsField = `${field}Translations` as keyof Store;
    const translations = store[translationsField] as TranslationCache | null;
    return translations?.[targetLanguage] || '';
  };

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
          type: 'STORE_TRANSLATE',
          collectionPointId: selectedCollectionPoint,
          targetLanguage,
          includeCollectionPoint: !targetIds,
          targetIds,
        }),
      });
      const result = await response.json();

      if (response.ok) {
        if (result.nothingToDo) {
          message.info(t('storeTranslate.noStoresNeedTranslate'));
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
      const response = await fetch('/api/stores/translate', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeIds: selectedRowKeys,
          targetLanguage,
        }),
      });
      const result = await response.json();

      if (response.ok) {
        message.success(t('storeTranslate.clearTranslationsSuccess', { count: result.count }));
        setSelectedRowKeys([]);
        void fetchStores();
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    }
  };

  const displayStores = showPendingOnly
    ? stores.filter((s) => s.translateStatus === 'pending')
    : stores;

  const columns: ColumnsType<Store> = [
    {
      title: t('stores.code'),
      dataIndex: 'code',
      key: 'code',
      width: 140,
      fixed: 'left',
    },
    {
      title: t('storeTranslate.fields.name'),
      key: 'name',
      width: 300,
      render: (_, record) => (
        <div>
          <div>
            <Text strong>{t('storeTranslate.original')}:</Text> {record.name}
          </div>
          {hasTranslation(record, 'name') && (
            <div style={{ marginTop: 4 }}>
              <Text type="success">{t('storeTranslate.translated')}:</Text>{' '}
              <Text type="success">{getTranslation(record, 'name')}</Text>
            </div>
          )}
        </div>
      ),
    },
    {
      title: t('storeTranslate.fields.address'),
      key: 'address',
      width: 350,
      render: (_, record) => {
        const fullAddress = [record.province, record.city, record.district, record.address]
          .filter(Boolean)
          .join('');
        return (
          <div>
            <div>
              <Text strong>{t('storeTranslate.original')}:</Text>{' '}
              <Tooltip title={fullAddress}>
                <Text ellipsis style={{ maxWidth: 280 }}>
                  {fullAddress}
                </Text>
              </Tooltip>
            </div>
            {hasTranslation(record, 'address') && (
              <div style={{ marginTop: 4 }}>
                <Text type="success">{t('storeTranslate.translated')}:</Text>{' '}
                <Tooltip title={getTranslation(record, 'address')}>
                  <Text type="success" ellipsis style={{ maxWidth: 280 }}>
                    {getTranslation(record, 'address')}
                  </Text>
                </Tooltip>
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: t('storeTranslate.fields.legalPerson'),
      key: 'legalPerson',
      width: 200,
      render: (_, record) => (
        <div>
          <div>
            <Text strong>{t('storeTranslate.original')}:</Text>{' '}
            {record.legalPerson || '-'}
          </div>
          {record.legalPerson && hasTranslation(record, 'legalPerson') && (
            <div style={{ marginTop: 4 }}>
              <Text type="success">{t('storeTranslate.translated')}:</Text>{' '}
              <Text type="success">{getTranslation(record, 'legalPerson')}</Text>
            </div>
          )}
        </div>
      ),
    },
    {
      title: t('storeTranslate.translateStatus'),
      key: 'translateStatus',
      width: 120,
      render: (_, record) =>
        record.translateStatus === 'translated' ? (
          <Tag icon={<CheckCircleOutlined />} color="success">
            {t('storeTranslate.statusTranslated')}
          </Tag>
        ) : (
          <Tag icon={<SyncOutlined />} color="default">
            {t('storeTranslate.statusPending')}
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
        <TranslationOutlined style={{ marginRight: 8 }} />
        {t('storeTranslate.title')}
      </Title>

      <Card variant="borderless" style={{ marginBottom: 24 }}>
        <Alert
          message={t('storeTranslate.description')}
          description={t('storeTranslate.descriptionDetail')}
          type="info"
          showIcon
          style={{ marginBottom: 24 }}
        />

        <Row gutter={24} style={{ marginBottom: 24 }}>
          <Col xs={24} md={6}>
            <div style={{ marginBottom: 8 }}>
              <Text strong>{t('storeTranslate.selectCollectionPoint')}</Text>
              <span style={{ color: 'red' }}> *</span>
            </div>
            <Select
              placeholder={t('storeTranslate.selectCollectionPointPlaceholder')}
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
              <Text strong>{t('storeTranslate.targetLanguage')}</Text>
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
                    ? t('storeTranslate.translateSelected', {
                        count: selectedRowKeys.length,
                      })
                    : allTranslated
                    ? t('storeTranslate.translateComplete')
                    : t('storeTranslate.translateAll')}
                </Button>
                <Popconfirm
                  title={t('storeTranslate.clearTranslationsConfirm')}
                  onConfirm={handleClearTranslations}
                  disabled={selectedRowKeys.length === 0}
                  destroyOnHidden
                >
                  <Button
                    danger
                    icon={<DeleteOutlined />}
                    disabled={selectedRowKeys.length === 0}
                  >
                    {t('storeTranslate.clearTranslations')}
                    {selectedRowKeys.length > 0 && ` (${selectedRowKeys.length})`}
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
                  checked={showPendingOnly}
                  onChange={setShowPendingOnly}
                  checkedChildren={t('storeTranslate.showPendingOnly')}
                  unCheckedChildren={t('storeTranslate.showAll')}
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

        {allTranslated && !jobActive && selectedCollectionPoint && stores.length > 0 && (
          <Alert
            message={t('storeTranslate.translateComplete')}
            description={t('storeTranslate.translateSuccess', {
              count: stats.translated,
            })}
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            style={{ marginBottom: 24 }}
          />
        )}

        {selectedCollectionPoint && stores.length > 0 && (
          <>
            <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
              <Col xs={12} sm={8}>
                <Card size="small">
                  <Statistic
                    title={t('storeTranslate.totalStores')}
                    value={stats.total}
                  />
                </Card>
              </Col>
              <Col xs={12} sm={8}>
                <Card size="small">
                  <Statistic
                    title={t('storeTranslate.translatedCount')}
                    value={stats.translated}
                    valueStyle={{ color: '#3f8600' }}
                    prefix={<CheckCircleOutlined />}
                  />
                </Card>
              </Col>
              <Col xs={12} sm={8}>
                <Card size="small">
                  <Statistic
                    title={t('storeTranslate.pendingCount')}
                    value={stats.pending}
                    valueStyle={{ color: '#faad14' }}
                    prefix={<SyncOutlined />}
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
              scroll={{ x: 1200, y: 500 }}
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
            message={t('storeTranslate.noStores')}
            description={t('storeTranslate.noStoresDesc')}
            type="warning"
            showIcon
          />
        )}
      </Card>
    </div>
  );
}
