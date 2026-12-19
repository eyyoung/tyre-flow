'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Card,
  Table,
  Button,
  Space,
  Typography,
  Upload,
  Steps,
  Result,
  Alert,
  Tag,
  App,
  Descriptions,
  Statistic,
  Row,
  Col,
  Select,
  Checkbox,
  Switch,
  Drawer,
} from 'antd';
import {
  FileExcelOutlined,
  CheckCircleOutlined,
  ImportOutlined,
  ArrowLeftOutlined,
  EnvironmentOutlined,
  ClearOutlined,
  TranslationOutlined,
  BookOutlined,
} from '@ant-design/icons';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import type { ColumnsType } from 'antd/es/table';
import type { UploadFile } from 'antd/es/upload/interface';
import { useCollectionPoint } from '@/contexts/CollectionPointContext';
import {
  checkCityConsistency,
  rowMentionsCity,
} from '@/lib/store-city-check';
import {
  BackgroundJobCard,
  isActiveBackgroundJob,
  type BackgroundJobRecord,
} from '@/components/jobs/BackgroundJobCard';
import { StoreOperationGuide } from '@/components/guide/StoreOperationGuide';

const { Title, Text } = Typography;
const { Dragger } = Upload;

interface PreviewStore {
  sourceFile: string;
  sourceRow: number;
  name: string;
  businessStatus: string;
  category: string;
  legalPerson: string | null;
  contactPhone: string | null;
  businessLicense: string | null;
  address: string;
  province: string | null;
  city: string | null;
  district: string | null;
  longitude: number | null;
  latitude: number | null;
  estimatedTravelMinutes: number | null;
}

interface FileSummary {
  fileName: string;
  detectedFormat: 'xlsx' | 'xls' | 'csv';
  encoding?: 'utf-8' | 'gb18030';
  headerRowNumber: number;
  rawRows: number;
  matchedFields: string[];
}

interface OtherCpConflict {
  collectionPointId: string;
  code: string;
  name: string;
  count: number;
  samples: string[];
}

interface CityConflictItem {
  city: string;
  province: string | null;
  importingCount: number;
  existingCollectionPoints: Array<{
    id: string;
    code: string;
    name: string;
    storeCount: number;
    districts: string[];
  }>;
}

interface PreviewResponse {
  previewToken: string;
  summary: {
    totalRawRows: number;
    filteredEmptyName: number;
    filteredInactiveStatus: number;
    filteredShortName: number;
    filteredByKeyword: number;
    filteredMissingAddress: number;
    dedupInBatch: number;
    dedupInCurrentCp?: number;
    dedupInOtherCp?: number;
    dedupInDb: number;
    readyCount: number;
    withCoordsCount: number;
    needGeocodeCount: number;
  };
  otherCpConflicts?: OtherCpConflict[];
  cityConflicts?: CityConflictItem[];
  cityCheck: {
    checked: boolean;
    cityCore: string;
    total: number;
    mismatch: number;
    ratio: number;
    blocked: boolean;
  };
  cityMismatchSamples: string[];
  configUsed: {
    enableKeywordFilter: boolean;
    minNameLength: number;
    whitelistCount: number;
    blacklistCount: number;
  };
  fileSummaries: FileSummary[];
  previewRows: PreviewStore[];
  totalReadyCount: number;
}

interface ImportResult {
  success: number;
  failed: number;
  skipped: number;
  errors: string[];
  jobs?: {
    geocodeJob: BackgroundJobRecord | null;
    translateJob: BackgroundJobRecord | null;
  };
}

export default function StoreImportPage() {
  const t = useTranslations();
  const locale = useLocale();
  const { message, modal } = App.useApp();
  const { collectionPoints, currentCollectionPoint, getTranslatedName } =
    useCollectionPoint();

  const [currentStep, setCurrentStep] = useState(0);
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [enableKeywordFilter, setEnableKeywordFilter] = useState(true);
  const [autoStartJobs, setAutoStartJobs] = useState(true);
  const [guideDrawerOpen, setGuideDrawerOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [previewData, setPreviewData] = useState<PreviewResponse | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

  const [geocodeJob, setGeocodeJob] = useState<BackgroundJobRecord | null>(null);
  const [translateJob, setTranslateJob] = useState<BackgroundJobRecord | null>(null);
  const pollRef = useRef<NodeJS.Timeout | null>(null);

  const [selectedCpId, setSelectedCpId] = useState<string | null>(null);
  const targetCpId = selectedCpId ?? currentCollectionPoint?.id ?? null;
  const [cityConfirmed, setCityConfirmed] = useState(false);

  const targetCollectionPoint = useMemo(
    () => collectionPoints.find((cp) => cp.id === targetCpId) ?? null,
    [collectionPoints, targetCpId]
  );

  // 预览阶段若切换目标收集点，实时按新城市重算城市一致性（最终入库服务端还会再核验一次）
  const liveCityCheck = useMemo(() => {
    if (!previewData) return null;
    if (previewData.previewRows.length === previewData.totalReadyCount) {
      return checkCityConsistency(
        previewData.previewRows,
        targetCollectionPoint?.city
      );
    }
    if (targetCpId && previewData.cityCheck.cityCore) {
      const targetCore = checkCityConsistency([], targetCollectionPoint?.city).cityCore;
      if (targetCore === previewData.cityCheck.cityCore) {
        return previewData.cityCheck;
      }
    }
    return checkCityConsistency(
      previewData.previewRows,
      targetCollectionPoint?.city
    );
  }, [previewData, targetCollectionPoint, targetCpId]);

  const liveCityMismatchSamples = useMemo(() => {
    if (!previewData || !liveCityCheck?.checked || liveCityCheck.mismatch === 0) {
      return '';
    }
    return previewData.previewRows
      .filter((s) => !rowMentionsCity(s, liveCityCheck.cityCore))
      .slice(0, 3)
      .map((s) => s.name)
      .join('、');
  }, [previewData, liveCityCheck]);

  const collectionPointOptions = useMemo(
    () =>
      collectionPoints
        .filter((cp) => cp.status !== 'DISABLED' || cp.id === targetCpId)
        .map((cp) => ({
          value: cp.id,
          label: `${cp.code} · ${getTranslatedName(cp)}${
            cp.city ? `（${cp.city}）` : ''
          }`,
        })),
    [collectionPoints, targetCpId, getTranslatedName]
  );

  // 导入完成页轮询后台任务进度
  useEffect(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }

    const activeIds: Array<{ kind: 'geocode' | 'translate'; id: string }> = [];
    if (isActiveBackgroundJob(geocodeJob) && geocodeJob) {
      activeIds.push({ kind: 'geocode', id: geocodeJob.id });
    }
    if (isActiveBackgroundJob(translateJob) && translateJob) {
      activeIds.push({ kind: 'translate', id: translateJob.id });
    }

    if (currentStep !== 2 || activeIds.length === 0) return;

    const poll = async () => {
      await Promise.all(
        activeIds.map(async ({ kind, id }) => {
          try {
            const res = await fetch(`/api/background-jobs/${id}`);
            if (!res.ok) return;
            const json = await res.json();
            if (json.data) {
              if (kind === 'geocode') setGeocodeJob(json.data);
              else setTranslateJob(json.data);
            }
          } catch {
            // 静默重试
          }
        })
      );
    };

    pollRef.current = setInterval(() => void poll(), 3000);
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [currentStep, geocodeJob, translateJob]);

  const handleTargetChange = (id: string) => {
    setSelectedCpId(id);
    setCityConfirmed(false);
  };

  const targetSelector = (
    <div style={{ marginBottom: 16 }}>
      <Text strong style={{ display: 'block', marginBottom: 8 }}>
        <EnvironmentOutlined style={{ marginRight: 6 }} />
        {t('storeImport.selectCollectionPoint')}
      </Text>
      <Select
        style={{ width: '100%', maxWidth: 480 }}
        size="large"
        showSearch
        optionFilterProp="label"
        placeholder={t('storeImport.selectCollectionPointPlaceholder')}
        value={targetCpId ?? undefined}
        options={collectionPointOptions}
        onChange={handleTargetChange}
      />
      <Text type="secondary" style={{ display: 'block', marginTop: 6 }}>
        {t('storeImport.targetHint')}
      </Text>
    </div>
  );

  // 上传并触发服务端清洗预览
  const handlePreview = async () => {
    if (!targetCollectionPoint) {
      message.error(t('ledgers.selectCollectionPointRequired'));
      return;
    }
    const rawFiles = fileList
      .map((f) => f.originFileObj)
      .filter((f): f is NonNullable<UploadFile['originFileObj']> => Boolean(f));
    if (rawFiles.length === 0) {
      message.warning(t('common.selectAtLeastOne'));
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('collectionPointId', targetCollectionPoint.id);
      formData.append('enableKeywordFilter', String(enableKeywordFilter));
      rawFiles.forEach((file) => {
        formData.append('files', file);
      });

      const response = await fetch('/api/stores/import/preview', {
        method: 'POST',
        body: formData,
      });
      const result = await response.json();

      if (response.ok) {
        setPreviewData(result);
        setCityConfirmed(false);
        setCurrentStep(1);
      } else {
        message.error(result.message || t('common.error'), 6);
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setUploading(false);
    }
  };

  // 点击确认导入
  const handleImport = () => {
    if (!targetCollectionPoint || !previewData) {
      message.error(t('ledgers.selectCollectionPointRequired'));
      return;
    }
    if (liveCityCheck?.blocked && !cityConfirmed) {
      message.warning(t('storeImport.cityMismatchConfirm'));
      return;
    }

    const targetName = `${targetCollectionPoint.code} ${getTranslatedName(
      targetCollectionPoint
    )}`;
    modal.confirm({
      title: t('storeImport.confirmTitle'),
      content: (
        <div>
          <p style={{ fontSize: 15 }}>
            {t('storeImport.confirmContent', {
              name: targetName,
              count: previewData.totalReadyCount,
            })}
          </p>
          {liveCityCheck?.checked && liveCityCheck.mismatch > 0 && (
            <Text type="warning">
              {t('storeImport.confirmCityWarning', {
                count: liveCityCheck.mismatch,
                city: targetCollectionPoint.city || '',
              })}
            </Text>
          )}
        </div>
      ),
      okText: t('storeImport.confirmOk'),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: liveCityCheck?.blocked },
      onOk: () => doImport(targetCollectionPoint.id),
    });
  };

  // 执行落库提交
  const doImport = async (collectionPointId: string) => {
    if (!previewData) return;
    setImporting(true);
    try {
      const response = await fetch('/api/stores/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          previewToken: previewData.previewToken,
          collectionPointId,
          forceCityMismatch: Boolean(liveCityCheck?.blocked && cityConfirmed),
          autoStartJobs,
        }),
      });
      const result = await response.json();

      if (response.ok) {
        setImportResult(result);
        setGeocodeJob(result.jobs?.geocodeJob ?? null);
        setTranslateJob(result.jobs?.translateJob ?? null);
        setCurrentStep(2);
        message.success(
          t('storeImport.importSuccess', { count: result.success })
        );
      } else if (result.code === 'CITY_MISMATCH') {
        message.error(
          t('storeImport.cityMismatchRejected', {
            count: result.mismatchCount,
            total: result.total,
            city: result.collectionPointCity,
          }),
          8
        );
      } else if (result.code === 'STAGING_EXPIRED') {
        message.error(t('storeImport.stagingExpired'), 6);
        handleReset();
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setImporting(false);
    }
  };

  const handleReset = () => {
    setCurrentStep(0);
    setFileList([]);
    setPreviewData(null);
    setImportResult(null);
    setGeocodeJob(null);
    setTranslateJob(null);
    setCityConfirmed(false);
  };

  const columns: ColumnsType<PreviewStore> = [
    {
      title: t('stores.name'),
      dataIndex: 'name',
      key: 'name',
      width: 220,
      ellipsis: true,
    },
    {
      title: t('storeImport.businessStatus'),
      dataIndex: 'businessStatus',
      key: 'businessStatus',
      width: 110,
      render: (v) =>
        v ? <Tag color="success">{v}</Tag> : <Text type="secondary">-</Text>,
    },
    {
      title: t('storeImport.category'),
      dataIndex: 'category',
      key: 'category',
      width: 130,
      ellipsis: true,
      render: (v) => v || '-',
    },
    {
      title: t('stores.legalPerson'),
      dataIndex: 'legalPerson',
      key: 'legalPerson',
      width: 100,
      render: (v) => v || '-',
    },
    {
      title: t('stores.contactPhone'),
      dataIndex: 'contactPhone',
      key: 'contactPhone',
      width: 150,
      ellipsis: true,
      render: (v) => v || '-',
    },
    {
      title: t('stores.businessLicense'),
      dataIndex: 'businessLicense',
      key: 'businessLicense',
      width: 185,
      ellipsis: true,
      render: (v) => v || '-',
    },
    {
      title: t('stores.address'),
      dataIndex: 'address',
      key: 'address',
      width: 260,
      ellipsis: true,
    },
    {
      title: t('stores.province'),
      dataIndex: 'province',
      key: 'province',
      width: 90,
      render: (v) => v || '-',
    },
    {
      title: t('stores.city'),
      dataIndex: 'city',
      key: 'city',
      width: 100,
      render: (v, record) => {
        const mismatch =
          liveCityCheck?.checked && !rowMentionsCity(record, liveCityCheck.cityCore);
        if (mismatch) {
          return <Tag color="warning">{v || '?'}</Tag>;
        }
        return v || '-';
      },
    },
    {
      title: t('stores.district'),
      dataIndex: 'district',
      key: 'district',
      width: 90,
      render: (v) => v || '-',
    },
    {
      title: t('storeCleanup.coordinates'),
      key: 'coordinates',
      width: 175,
      render: (_, record) =>
        record.longitude && record.latitude ? (
          <Text type="success">
            {record.longitude.toFixed(6)}, {record.latitude.toFixed(6)}
          </Text>
        ) : (
          <Text type="secondary">-</Text>
        ),
    },
    {
      title: t('stores.estimatedTravelMinutes'),
      dataIndex: 'estimatedTravelMinutes',
      key: 'estimatedTravelMinutes',
      width: 100,
      render: (v) => (v !== null ? `${v} ${t('storeCleanup.minutes')}` : '-'),
    },
  ];

  const steps = [
    {
      title: t('storeImport.step1'),
      description: t('storeImport.step1Desc'),
    },
    {
      title: t('storeImport.step2'),
      description: t('storeImport.step2Desc'),
    },
    {
      title: t('storeImport.step3'),
      description: t('storeImport.step3Desc'),
    },
  ];

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
          marginBottom: 24,
        }}
      >
        <Title level={4} style={{ margin: 0 }}>
          <ImportOutlined style={{ marginRight: 8 }} />
          {t('storeImport.title')}
        </Title>
        <Space wrap>
          <Link href={`/${locale}/dashboard/collection-points/coverage`}>
            <Button icon={<EnvironmentOutlined />}>
              {t('storeImport.openCoverageMapBtn')}
            </Button>
          </Link>
          <Button
            type="primary"
            ghost
            icon={<BookOutlined />}
            onClick={() => setGuideDrawerOpen(true)}
          >
            {t('storeImport.openGuideBtn')}
          </Button>
        </Space>
      </div>

      <Card variant="borderless" style={{ marginBottom: 24 }}>
        <Steps
          current={currentStep}
          items={steps}
          style={{ marginBottom: 32 }}
        />

        {/* 步骤 1：多文件上传 */}
        {currentStep === 0 && (
          <div>
            {targetSelector}

            <Alert
              message={t('storeImport.uploadTip')}
              description={t('storeImport.uploadTipDesc')}
              type="info"
              showIcon
              style={{ marginBottom: 20 }}
            />

            <div style={{ marginBottom: 20 }}>
              <Space align="start">
                <Switch
                  checked={enableKeywordFilter}
                  onChange={setEnableKeywordFilter}
                />
                <div>
                  <Text strong>{t('storeImport.enableKeywordFilter')}</Text>
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {t('storeImport.enableKeywordFilterDesc')}
                    </Text>
                  </div>
                </div>
              </Space>
            </div>

            <Dragger
              accept=".xlsx,.xls,.csv"
              multiple
              maxCount={20}
              fileList={fileList}
              beforeUpload={() => false}
              onChange={({ fileList: next }) => setFileList(next)}
              disabled={!targetCollectionPoint}
            >
              <p className="ant-upload-drag-icon">
                <FileExcelOutlined style={{ fontSize: 48, color: '#52c41a' }} />
              </p>
              <p className="ant-upload-text">{t('storeImport.uploadText')}</p>
              <p className="ant-upload-hint">{t('storeImport.uploadHint')}</p>
            </Dragger>

            <Space style={{ marginTop: 24 }}>
              <Button
                type="primary"
                icon={<ImportOutlined />}
                onClick={handlePreview}
                loading={uploading}
                disabled={!targetCollectionPoint || fileList.length === 0}
              >
                {uploading
                  ? t('storeImport.uploadingAndCleaning')
                  : t('storeImport.uploadAndPreview')}
              </Button>
            </Space>
          </div>
        )}

        {/* 步骤 2：服务端清洗结果预览 */}
        {currentStep === 1 && previewData && (
          <div>
            {targetSelector}

            {/* 文件解析摘要 */}
            <Card
              size="small"
              title={t('storeImport.fileSummaryTitle')}
              style={{ marginBottom: 16 }}
            >
              <Space direction="vertical" style={{ width: '100%' }} size={6}>
                {previewData.fileSummaries.map((f) => (
                  <div key={f.fileName}>
                    <Space wrap size="small">
                      <Text strong>{f.fileName}</Text>
                      <Tag color="blue">{f.detectedFormat.toUpperCase()}</Tag>
                      {f.encoding && <Tag>{f.encoding.toUpperCase()}</Tag>}
                      <Text type="secondary">
                        {t('storeImport.headerRow')}: #{f.headerRowNumber}
                      </Text>
                      <Text type="secondary">
                        {t('storeImport.rawRows')}: {f.rawRows}
                      </Text>
                    </Space>
                  </div>
                ))}
              </Space>
            </Card>

            {/* 清洗漏斗统计 */}
            <Card
              size="small"
              title={t('storeImport.cleaningFunnel')}
              style={{ marginBottom: 16 }}
            >
              <Row gutter={[12, 12]}>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.rawRows')}
                    value={previewData.summary.totalRawRows}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.filteredInactiveStatus')}
                    value={previewData.summary.filteredInactiveStatus}
                    valueStyle={{ color: '#cf1322' }}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.filteredShortName', {
                      min: previewData.configUsed.minNameLength,
                    })}
                    value={previewData.summary.filteredShortName}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.filteredByKeyword')}
                    value={previewData.summary.filteredByKeyword}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.filteredMissingAddress')}
                    value={previewData.summary.filteredMissingAddress}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.dedupInBatch')}
                    value={previewData.summary.dedupInBatch}
                    valueStyle={{ color: '#faad14' }}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.dedupInCurrentCp')}
                    value={
                      previewData.summary.dedupInCurrentCp ??
                      previewData.summary.dedupInDb
                    }
                    valueStyle={{ color: '#faad14' }}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.dedupInOtherCp')}
                    value={previewData.summary.dedupInOtherCp ?? 0}
                    valueStyle={{
                      color:
                        (previewData.summary.dedupInOtherCp ?? 0) > 0
                          ? '#cf1322'
                          : undefined,
                    }}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.readyToImport')}
                    value={previewData.summary.readyCount}
                    valueStyle={{ color: '#3f8600' }}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.withCoordsCount')}
                    value={previewData.summary.withCoordsCount}
                  />
                </Col>
                <Col xs={12} sm={6} md={4}>
                  <Statistic
                    title={t('storeImport.needGeocodeCount')}
                    value={previewData.summary.needGeocodeCount}
                    valueStyle={{ color: '#1890ff' }}
                  />
                </Col>
              </Row>
            </Card>

            <Descriptions bordered size="small" style={{ marginBottom: 16 }}>
              <Descriptions.Item label={t('stores.collectionPoint')}>
                {targetCollectionPoint ? (
                  <Text strong>
                    {targetCollectionPoint.code}{' '}
                    {getTranslatedName(targetCollectionPoint)}
                  </Text>
                ) : (
                  '-'
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('storeImport.collectionPointCity')}>
                {targetCollectionPoint?.city || (
                  <Text type="secondary">{t('storeImport.cityNotSet')}</Text>
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('storeImport.readyToImport')}>
                <Text type="success">{previewData.totalReadyCount}</Text>
              </Descriptions.Item>
            </Descriptions>

            {previewData.otherCpConflicts &&
              previewData.otherCpConflicts.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 16 }}
                  message={t('storeImport.otherCpConflictTitle', {
                    count: previewData.summary.dedupInOtherCp ?? 0,
                  })}
                  description={
                    <ul style={{ margin: 0, paddingLeft: 20 }}>
                      {previewData.otherCpConflicts.map((c) => (
                        <li key={c.collectionPointId}>
                          <Text strong>
                            {c.code} {c.name}
                          </Text>
                          ：{c.count} 条
                          {c.samples.length > 0
                            ? `（例如：${c.samples.join('、')}）`
                            : ''}
                        </li>
                      ))}
                    </ul>
                  }
                />
              )}

            {previewData.cityConflicts && previewData.cityConflicts.length > 0 && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                message={
                  <Space wrap>
                    <span>{t('storeImport.cityConflictTitle')}</span>
                    <Link href={`/${locale}/dashboard/collection-points/coverage`}>
                      {t('storeImport.viewCoverageMap')}
                    </Link>
                  </Space>
                }
                description={
                  <ul style={{ margin: 0, paddingLeft: 20 }}>
                    {previewData.cityConflicts.map((cc) => (
                      <li key={cc.city}>
                        {t('storeImport.cityConflictItem', {
                          city: cc.city,
                          count: cc.importingCount,
                        })}{' '}
                        {cc.existingCollectionPoints.map((cp) => (
                          <Tag key={cp.id} color="volcano">
                            {cp.code} {cp.name} ({cp.storeCount})
                            {cp.districts.length > 0
                              ? ` [${cp.districts.slice(0, 5).join('、')}${
                                  cp.districts.length > 5 ? '…' : ''
                                }]`
                              : ''}
                          </Tag>
                        ))}
                      </li>
                    ))}
                  </ul>
                }
              />
            )}

            {targetCollectionPoint && liveCityCheck && !liveCityCheck.checked && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                message={t('storeImport.cityCheckSkipped')}
              />
            )}

            {liveCityCheck?.checked && liveCityCheck.mismatch > 0 && (
              <Alert
                type={liveCityCheck.blocked ? 'error' : 'warning'}
                showIcon
                style={{ marginBottom: 16 }}
                message={
                  liveCityCheck.blocked
                    ? t('storeImport.cityMismatchMost', {
                        count: liveCityCheck.mismatch,
                        total: liveCityCheck.total,
                        city: targetCollectionPoint?.city || '',
                      })
                    : t('storeImport.cityMismatchSome', {
                        count: liveCityCheck.mismatch,
                        city: targetCollectionPoint?.city || '',
                      })
                }
                description={
                  <div>
                    {(liveCityMismatchSamples ||
                      previewData.cityMismatchSamples.length > 0) && (
                      <div>
                        {t('storeImport.cityMismatchSample', {
                          names:
                            liveCityMismatchSamples ||
                            previewData.cityMismatchSamples.join('、'),
                        })}
                      </div>
                    )}
                    {liveCityCheck.blocked && (
                      <Checkbox
                        style={{ marginTop: 8 }}
                        checked={cityConfirmed}
                        onChange={(e) => setCityConfirmed(e.target.checked)}
                      >
                        {t('storeImport.cityMismatchConfirm')}
                      </Checkbox>
                    )}
                  </div>
                }
              />
            )}

            {previewData.totalReadyCount > previewData.previewRows.length && (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 12 }}
                message={t('storeImport.previewLimitNotice', {
                  shown: previewData.previewRows.length,
                  total: previewData.totalReadyCount,
                })}
              />
            )}

            <Table
              columns={columns}
              dataSource={previewData.previewRows}
              rowKey={(r) => `${r.sourceFile}-${r.sourceRow}`}
              scroll={{ x: 1800, y: 400 }}
              pagination={{
                pageSize: 50,
                showTotal: (total) => t('common.total', { count: total }),
              }}
              size="small"
            />

            <div style={{ marginTop: 16 }}>
              <Checkbox
                checked={autoStartJobs}
                onChange={(e) => setAutoStartJobs(e.target.checked)}
              >
                <Text strong>{t('storeImport.autoStartJobs')}</Text>
              </Checkbox>
              <div style={{ marginLeft: 24 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {t('storeImport.autoStartJobsDesc')}
                </Text>
              </div>
            </div>

            <Space style={{ marginTop: 24 }}>
              <Button icon={<ArrowLeftOutlined />} onClick={handleReset}>
                {t('common.back')}
              </Button>
              <Button
                type="primary"
                danger={Boolean(liveCityCheck?.blocked)}
                icon={<ImportOutlined />}
                onClick={handleImport}
                loading={importing}
                disabled={
                  previewData.totalReadyCount === 0 ||
                  !targetCollectionPoint ||
                  Boolean(liveCityCheck?.blocked && !cityConfirmed)
                }
              >
                {t('storeImport.importButton', {
                  count: previewData.totalReadyCount,
                })}
              </Button>
            </Space>
          </div>
        )}

        {/* 步骤 3：导入结果与后台任务进度 */}
        {currentStep === 2 && importResult && (
          <div>
            <Result
              status="success"
              title={t('storeImport.importComplete')}
              subTitle={t('storeImport.importSummary', {
                success: importResult.success,
                skipped: importResult.skipped,
                failed: importResult.failed,
              })}
              extra={[
                <Button type="primary" key="again" onClick={handleReset}>
                  {t('storeImport.importAgain')}
                </Button>,
                <Link key="cleanup" href={`/${locale}/dashboard/stores/cleanup`}>
                  <Button icon={<ClearOutlined />}>
                    {t('storeImport.goToCleanup')}
                  </Button>
                </Link>,
                <Link key="translate" href={`/${locale}/dashboard/stores/translate`}>
                  <Button icon={<TranslationOutlined />}>
                    {t('storeImport.goToTranslate')}
                  </Button>
                </Link>,
              ]}
            />

            <Row gutter={24} style={{ marginTop: 24 }}>
              <Col span={8}>
                <Card>
                  <Statistic
                    title={t('storeImport.successCount')}
                    value={importResult.success}
                    valueStyle={{ color: '#3f8600' }}
                    prefix={<CheckCircleOutlined />}
                  />
                </Card>
              </Col>
              <Col span={8}>
                <Card>
                  <Statistic
                    title={t('storeImport.skippedCount')}
                    value={importResult.skipped}
                    valueStyle={{ color: '#faad14' }}
                  />
                </Card>
              </Col>
              <Col span={8}>
                <Card>
                  <Statistic
                    title={t('storeImport.failedCount')}
                    value={importResult.failed}
                    valueStyle={{ color: '#cf1322' }}
                  />
                </Card>
              </Col>
            </Row>

            {(geocodeJob || translateJob) && (
              <div style={{ marginTop: 24 }}>
                <Title level={5}>{t('storeImport.backgroundJobsTitle')}</Title>
                <Row gutter={[16, 16]}>
                  {geocodeJob && (
                    <Col xs={24} md={12}>
                      <BackgroundJobCard
                        job={geocodeJob}
                        onUpdated={setGeocodeJob}
                      />
                    </Col>
                  )}
                  {translateJob && (
                    <Col xs={24} md={12}>
                      <BackgroundJobCard
                        job={translateJob}
                        onUpdated={setTranslateJob}
                      />
                    </Col>
                  )}
                </Row>
              </div>
            )}

            {importResult.errors.length > 0 && (
              <Alert
                message={t('storeImport.errorDetails')}
                description={
                  <ul style={{ margin: 0, paddingLeft: 20 }}>
                    {importResult.errors.slice(0, 10).map((err, idx) => (
                      <li key={idx}>{err}</li>
                    ))}
                    {importResult.errors.length > 10 && (
                      <li>
                        ...{' '}
                        {t('storeImport.moreErrors', {
                          count: importResult.errors.length - 10,
                        })}
                      </li>
                    )}
                  </ul>
                }
                type="warning"
                style={{ marginTop: 24 }}
              />
            )}
          </div>
        )}
      </Card>

      <Drawer
        title={t('storeImport.guideDrawerTitle')}
        open={guideDrawerOpen}
        onClose={() => setGuideDrawerOpen(false)}
        width={820}
        styles={{ body: { paddingTop: 16 } }}
        extra={
          <Link
            href={`/${locale}/dashboard/guide`}
            onClick={() => setGuideDrawerOpen(false)}
          >
            <Button type="link" size="small">
              {t('storeImport.openFullGuide')}
            </Button>
          </Link>
        }
      >
        <StoreOperationGuide
          mode="drawer"
          onNavigate={() => setGuideDrawerOpen(false)}
        />
      </Drawer>
    </div>
  );
}
