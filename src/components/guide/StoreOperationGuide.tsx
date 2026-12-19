'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Image,
  Progress,
  Row,
  Space,
  Statistic,
  Steps,
  Tag,
  Typography,
} from 'antd';
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClearOutlined,
  CopyOutlined,
  ImportOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  SearchOutlined,
  ShopOutlined,
  TranslationOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCollectionPoint } from '@/contexts/CollectionPointContext';

const { Title, Text, Paragraph } = Typography;

export const TARGET_VALID_STORES = 3000;
export const QICHACHA_KEYWORDS = ['轮胎', '汽修', '汽配'] as const;

export interface StoreOperationGuideProps {
  mode?: 'page' | 'drawer';
  onNavigate?: () => void;
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fallback below for non-HTTPS or restricted clipboard contexts
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error('copy_failed');
  }
}

export function StoreOperationGuide({
  mode = 'page',
  onNavigate,
}: StoreOperationGuideProps) {
  const t = useTranslations();
  const locale = useLocale();
  const { message } = App.useApp();
  const { currentCollectionPoint, getTranslatedName } = useCollectionPoint();

  const [activeStep, setActiveStep] = useState(0);
  const [copiedKeyword, setCopiedKeyword] = useState<string | null>(null);
  const [activeStoreCount, setActiveStoreCount] = useState<number | null>(null);
  const [loadingCount, setLoadingCount] = useState(false);

  const stage1Ref = useRef<HTMLDivElement>(null);
  const stage2Ref = useRef<HTMLDivElement>(null);
  const stage3Ref = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isDrawer = mode === 'drawer';

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const fetchActiveStoreCount = useCallback(
    async (collectionPointId: string, signal?: AbortSignal) => {
      setLoadingCount(true);
      try {
        const params = new URLSearchParams({
          collectionPointId,
          status: 'ACTIVE',
          isVirtual: 'false',
          pageSize: '1',
        });
        const response = await fetch(`/api/stores?${params.toString()}`, {
          signal,
        });
        if (!response.ok) {
          throw new Error('fetch_failed');
        }
        const result = await response.json();
        if (!signal?.aborted) {
          setActiveStoreCount(typeof result.total === 'number' ? result.total : 0);
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError' && !signal?.aborted) {
          setActiveStoreCount(null);
        }
      } finally {
        if (!signal?.aborted) {
          setLoadingCount(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!currentCollectionPoint?.id) {
      setActiveStoreCount(null);
      return;
    }
    const controller = new AbortController();
    fetchActiveStoreCount(currentCollectionPoint.id, controller.signal);
    return () => controller.abort();
  }, [currentCollectionPoint?.id, fetchActiveStoreCount]);

  const handleCopyKeyword = async (keyword: string) => {
    try {
      await copyTextToClipboard(keyword);
      setCopiedKeyword(keyword);
      message.success(t('operationGuide.copiedToast', { keyword }));
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedKeyword((prev) => (prev === keyword ? null : prev));
      }, 2000);
    } catch {
      message.error(t('operationGuide.copyFailed'));
    }
  };

  const handleStepClick = (stepIndex: number) => {
    setActiveStep(stepIndex);
    const targets = [stage1Ref, stage2Ref, stage3Ref];
    targets[stepIndex]?.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  };

  const count = activeStoreCount ?? 0;
  const remaining = Math.max(0, TARGET_VALID_STORES - count);
  const progressPercent = Math.min(
    100,
    Math.round((count / TARGET_VALID_STORES) * 1000) / 10
  );
  const targetMet = activeStoreCount !== null && count >= TARGET_VALID_STORES;

  const formattedTarget = TARGET_VALID_STORES.toLocaleString();

  const cardVariant = isDrawer ? 'outlined' : 'borderless';
  const sectionGap = isDrawer ? 16 : 20;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: sectionGap }}>
      {/* 页面标题（仅独立页面模式显示） */}
      {!isDrawer && (
        <div>
          <Title level={4} style={{ margin: 0 }}>
            <SearchOutlined style={{ marginRight: 8 }} />
            {t('operationGuide.title')}
          </Title>
          <Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
            {t('operationGuide.subtitle', { target: formattedTarget })}
          </Paragraph>
        </div>
      )}

      {/* 当前收集点 3,000 达标进度 */}
      <Card
        variant={cardVariant}
        size={isDrawer ? 'small' : 'default'}
        title={
          <Space wrap>
            <span>{t('operationGuide.progressTitle')}</span>
            {currentCollectionPoint && (
              <Tag color="blue">
                {currentCollectionPoint.code} {getTranslatedName(currentCollectionPoint)}
              </Tag>
            )}
            {currentCollectionPoint && activeStoreCount !== null && (
              <Tag color={targetMet ? 'success' : 'processing'}>
                {targetMet
                  ? t('operationGuide.progressMet')
                  : t('operationGuide.progressInProgress')}
              </Tag>
            )}
          </Space>
        }
        extra={
          currentCollectionPoint ? (
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loadingCount}
              onClick={() => fetchActiveStoreCount(currentCollectionPoint.id)}
            >
              {t('operationGuide.refreshProgress')}
            </Button>
          ) : null
        }
      >
        {!currentCollectionPoint ? (
          <Alert type="info" showIcon message={t('operationGuide.progressNoCp')} />
        ) : (
          <div>
            <Row gutter={[16, 12]} style={{ marginBottom: 12 }}>
              <Col xs={24} sm={8}>
                <Statistic
                  title={t('operationGuide.progressTargetLabel')}
                  value={TARGET_VALID_STORES}
                  suffix={t('operationGuide.storeUnit')}
                />
              </Col>
              <Col xs={12} sm={8}>
                <Statistic
                  title={t('operationGuide.progressCurrentLabel')}
                  value={activeStoreCount !== null ? count : '-'}
                  suffix={activeStoreCount !== null ? t('operationGuide.storeUnit') : undefined}
                  valueStyle={{ color: targetMet ? '#3f8600' : '#1677ff' }}
                />
              </Col>
              <Col xs={12} sm={8}>
                <Statistic
                  title={t('operationGuide.progressRemainingLabel')}
                  value={activeStoreCount !== null ? remaining : '-'}
                  suffix={activeStoreCount !== null ? t('operationGuide.storeUnit') : undefined}
                  valueStyle={{ color: targetMet ? '#3f8600' : '#fa8c16' }}
                />
              </Col>
            </Row>
            <Progress
              percent={progressPercent}
              status={targetMet ? 'success' : 'active'}
            />
          </div>
        )}
      </Card>

      {/* 三阶段导航 */}
      <Card variant={cardVariant} size="small">
        <Steps
          current={activeStep}
          onChange={handleStepClick}
          size={isDrawer ? 'small' : 'default'}
          items={[
            {
              title: t('operationGuide.step1Title'),
              description: t('operationGuide.step1Sub'),
            },
            {
              title: t('operationGuide.step2Title'),
              description: t('operationGuide.step2Sub'),
            },
            {
              title: t('operationGuide.step3Title'),
              description: t('operationGuide.step3Sub'),
            },
          ]}
        />
      </Card>

      {/* 阶段 1：搜前查重与企查查导出 */}
      <div ref={stage1Ref} style={{ scrollMarginTop: 16 }}>
        <Card
          variant={cardVariant}
          size={isDrawer ? 'small' : 'default'}
          title={
            <Space>
              <Tag color="blue">{t('operationGuide.stage1Badge')}</Tag>
              <span>{t('operationGuide.stage1Heading')}</span>
            </Space>
          }
          extra={
            <Link
              href={`/${locale}/dashboard/collection-points/coverage`}
              onClick={onNavigate}
            >
              <Button type="link" size="small" icon={<RadarChartOutlined />}>
                {t('operationGuide.goCoverageMap')}
              </Button>
            </Link>
          }
        >
          {/* 1.1 城市辐射图避重 */}
          <Title level={5} style={{ marginTop: 0 }}>
            {t('operationGuide.stage1Step1Title')}
          </Title>
          <Paragraph style={{ marginBottom: 12 }}>
            {t('operationGuide.stage1Step1Desc')}
          </Paragraph>
          <Link
            href={`/${locale}/dashboard/collection-points/coverage`}
            onClick={onNavigate}
          >
            <Button icon={<RadarChartOutlined />}>
              {t('operationGuide.goCoverageMap')}
              <ArrowRightOutlined />
            </Button>
          </Link>

          <Divider style={{ margin: '20px 0' }} />

          {/* 1.2 企查查筛选参数与单关键词导出 */}
          <Title level={5} style={{ marginTop: 0 }}>
            {t('operationGuide.stage1Step2Title')}
          </Title>

          <Alert
            type="warning"
            showIcon
            icon={<WarningOutlined />}
            message={t('operationGuide.singleKeywordWarningTitle')}
            description={t('operationGuide.singleKeywordWarningDesc')}
            style={{ marginBottom: 16 }}
          />

          <div style={{ marginBottom: 16 }}>
            <Text strong style={{ display: 'block', marginBottom: 8 }}>
              {t('operationGuide.keywordsLabel')}
            </Text>
            <Space wrap size={[12, 8]}>
              {QICHACHA_KEYWORDS.map((kw) => {
                const isCopied = copiedKeyword === kw;
                return (
                  <Button
                    key={kw}
                    type={isCopied ? 'primary' : 'default'}
                    icon={isCopied ? <CheckOutlined /> : <CopyOutlined />}
                    onClick={() => handleCopyKeyword(kw)}
                  >
                    <span style={{ fontWeight: 600, marginRight: 6 }}>{kw}</span>
                    <Text
                      style={{
                        fontSize: 12,
                        color: isCopied ? '#fff' : undefined,
                      }}
                      type={isCopied ? undefined : 'secondary'}
                    >
                      {isCopied
                        ? t('operationGuide.copiedBtn')
                        : t('operationGuide.copyBtn')}
                    </Text>
                  </Button>
                );
              })}
            </Space>
          </div>

          <Descriptions
            bordered
            size="small"
            column={1}
            style={{ marginBottom: 16 }}
          >
            <Descriptions.Item label={t('operationGuide.filterKeywordTerm')}>
              {t('operationGuide.filterKeywordValue')}
            </Descriptions.Item>
            <Descriptions.Item label={t('operationGuide.filterRegionTerm')}>
              {t('operationGuide.filterRegionValue')}
            </Descriptions.Item>
            <Descriptions.Item label={t('operationGuide.filterStatusTerm')}>
              {t('operationGuide.filterStatusValue')}
            </Descriptions.Item>
          </Descriptions>

          <Card
            size="small"
            title={t('operationGuide.screenshotTitle')}
            style={{ marginBottom: 20, background: '#fafafa' }}
          >
            <div style={{ textAlign: 'center' }}>
              <Image
                src="/images/qichacha-search-filter.jpg"
                alt={t('operationGuide.screenshotTitle')}
                style={{
                  maxWidth: '100%',
                  borderRadius: 6,
                  border: '1px solid #f0f0f0',
                }}
              />
            </div>
            <Text
              type="secondary"
              style={{ display: 'block', marginTop: 8, fontSize: 12 }}
            >
              {t('operationGuide.screenshotCaption')}
            </Text>
          </Card>

          {/* 1.3 右下角可用企业数与 3,000 目标扩城 */}
          <Title level={5} style={{ marginTop: 0 }}>
            {t('operationGuide.stage1Step3Title')}
          </Title>
          <Alert
            type="info"
            showIcon
            message={t('operationGuide.stage1TargetNoteTitle', {
              target: formattedTarget,
            })}
            description={t('operationGuide.stage1TargetNoteDesc', {
              target: formattedTarget,
            })}
            style={{ marginBottom: 12 }}
          />
          <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.9 }}>
            <li>
              {t('operationGuide.stage1ExpandBullet1', {
                target: formattedTarget,
              })}
            </li>
            <li>{t('operationGuide.stage1ExpandBullet2')}</li>
          </ul>
        </Card>
      </div>

      {/* 阶段 2：批量导入与后台自动化处理 */}
      <div ref={stage2Ref} style={{ scrollMarginTop: 16 }}>
        <Card
          variant={cardVariant}
          size={isDrawer ? 'small' : 'default'}
          title={
            <Space>
              <Tag color="cyan">{t('operationGuide.stage2Badge')}</Tag>
              <span>{t('operationGuide.stage2Heading')}</span>
            </Space>
          }
          extra={
            !isDrawer ? (
              <Link
                href={`/${locale}/dashboard/stores/import`}
                onClick={onNavigate}
              >
                <Button type="link" size="small" icon={<ImportOutlined />}>
                  {t('operationGuide.goStoreImport')}
                </Button>
              </Link>
            ) : null
          }
        >
          <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.9 }}>
            <li style={{ marginBottom: 10 }}>
              <Text strong>{t('operationGuide.stage2Bullet1Title')}</Text>
              <div>
                <Text type="secondary">
                  {t('operationGuide.stage2Bullet1Desc')}
                </Text>
              </div>
            </li>
            <li style={{ marginBottom: 10 }}>
              <Text strong>{t('operationGuide.stage2Bullet2Title')}</Text>
              <div>
                <Text type="secondary">
                  {t('operationGuide.stage2Bullet2Desc', {
                    target: formattedTarget,
                  })}
                </Text>
              </div>
            </li>
            <li>
              <Text strong>{t('operationGuide.stage2Bullet3Title')}</Text>
              <div>
                <Text type="secondary">
                  {t('operationGuide.stage2Bullet3Desc')}
                </Text>
              </div>
            </li>
          </ol>

          {!isDrawer && (
            <div style={{ marginTop: 16 }}>
              <Link
                href={`/${locale}/dashboard/stores/import`}
                onClick={onNavigate}
              >
                <Button type="primary" icon={<ImportOutlined />}>
                  {t('operationGuide.goStoreImport')}
                  <ArrowRightOutlined />
                </Button>
              </Link>
            </div>
          )}
        </Card>
      </div>

      {/* 阶段 3：门店数据收尾与翻译核查 */}
      <div ref={stage3Ref} style={{ scrollMarginTop: 16 }}>
        <Card
          variant={cardVariant}
          size={isDrawer ? 'small' : 'default'}
          title={
            <Space>
              <Tag color="green">{t('operationGuide.stage3Badge')}</Tag>
              <span>{t('operationGuide.stage3Heading')}</span>
            </Space>
          }
        >
          <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.9 }}>
            <li style={{ marginBottom: 10 }}>
              <Text strong>{t('operationGuide.stage3Bullet1Title')}</Text>
              <div>
                <Text type="secondary">
                  {t('operationGuide.stage3Bullet1Desc')}
                </Text>
              </div>
            </li>
            <li>
              <Text strong>{t('operationGuide.stage3Bullet2Title')}</Text>
              <div>
                <Text type="secondary">
                  {t('operationGuide.stage3Bullet2Desc')}
                </Text>
              </div>
            </li>
          </ol>

          <Alert
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            message={t('operationGuide.stage3AcceptTitle')}
            description={
              <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
                <li>
                  {t('operationGuide.stage3Accept1', {
                    target: formattedTarget,
                  })}
                </li>
                <li>{t('operationGuide.stage3Accept2')}</li>
                <li>{t('operationGuide.stage3Accept3')}</li>
              </ul>
            }
            style={{ marginTop: 16, marginBottom: 16 }}
          />

          <Space wrap>
            <Link
              href={`/${locale}/dashboard/stores/cleanup`}
              onClick={onNavigate}
            >
              <Button icon={<ClearOutlined />}>
                {t('operationGuide.goStoreCleanup')}
              </Button>
            </Link>
            <Link
              href={`/${locale}/dashboard/stores/translate`}
              onClick={onNavigate}
            >
              <Button icon={<TranslationOutlined />}>
                {t('operationGuide.goStoreTranslate')}
              </Button>
            </Link>
            <Link href={`/${locale}/dashboard/stores`} onClick={onNavigate}>
              <Button icon={<ShopOutlined />}>
                {t('operationGuide.goStoreList')}
              </Button>
            </Link>
          </Space>
        </Card>
      </div>
    </div>
  );
}
