'use client';

import React, { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Popconfirm,
  Progress,
  Space,
  Tag,
  Typography,
  App,
} from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  StopOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useTranslations } from 'next-intl';

const { Text } = Typography;

export interface BackgroundJobRecord {
  id: string;
  type: 'STORE_GEOCODE' | 'STORE_TRANSLATE' | 'VEHICLE_TRANSLATE';
  collectionPointId: string;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  targetLanguage: string | null;
  includeCollectionPoint: boolean;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  errorMessage: string | null;
  cancelRequestedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function isActiveBackgroundJob(
  job: BackgroundJobRecord | null | undefined
): boolean {
  return Boolean(job && (job.status === 'PENDING' || job.status === 'PROCESSING'));
}

interface BackgroundJobCardProps {
  job: BackgroundJobRecord;
  title?: string;
  onUpdated?: (job: BackgroundJobRecord) => void;
  style?: React.CSSProperties;
}

export function BackgroundJobCard({
  job,
  title,
  onUpdated,
  style,
}: BackgroundJobCardProps) {
  const t = useTranslations();
  const { message } = App.useApp();
  const [cancelling, setCancelling] = useState(false);

  const isCancelling = job.status === 'PROCESSING' && Boolean(job.cancelRequestedAt);
  const isActive = isActiveBackgroundJob(job);
  const percent =
    job.total > 0 ? Math.min(100, Math.round((job.processed / job.total) * 100)) : 0;

  const jobTypeLabel =
    job.type === 'STORE_GEOCODE'
      ? t('backgroundJobs.types.STORE_GEOCODE')
      : job.type === 'STORE_TRANSLATE'
      ? t('backgroundJobs.types.STORE_TRANSLATE')
      : t('backgroundJobs.types.VEHICLE_TRANSLATE');

  const renderStatusTag = () => {
    if (isCancelling) {
      return (
        <Tag icon={<SyncOutlined spin />} color="warning">
          {t('backgroundJobs.status.CANCELLING')}
        </Tag>
      );
    }
    switch (job.status) {
      case 'PENDING':
        return (
          <Tag icon={<ClockCircleOutlined />} color="default">
            {t('backgroundJobs.status.PENDING')}
          </Tag>
        );
      case 'PROCESSING':
        return (
          <Tag icon={<SyncOutlined spin />} color="processing">
            {t('backgroundJobs.status.PROCESSING')}
          </Tag>
        );
      case 'COMPLETED':
        return (
          <Tag icon={<CheckCircleOutlined />} color="success">
            {t('backgroundJobs.status.COMPLETED')}
          </Tag>
        );
      case 'CANCELLED':
        return (
          <Tag icon={<StopOutlined />} color="warning">
            {t('backgroundJobs.status.CANCELLED')}
          </Tag>
        );
      case 'FAILED':
        return (
          <Tag icon={<CloseCircleOutlined />} color="error">
            {t('backgroundJobs.status.FAILED')}
          </Tag>
        );
    }
  };

  const handleCancel = async () => {
    setCancelling(true);
    try {
      const response = await fetch(`/api/background-jobs/${job.id}/cancel`, {
        method: 'POST',
      });
      const result = await response.json();
      if (response.ok) {
        message.info(
          result.data?.status === 'CANCELLED'
            ? t('backgroundJobs.cancelled')
            : t('backgroundJobs.cancelRequested')
        );
        if (result.data && onUpdated) {
          onUpdated(result.data);
        }
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setCancelling(false);
    }
  };

  const progressStatus =
    job.status === 'FAILED'
      ? 'exception'
      : job.status === 'COMPLETED'
      ? 'success'
      : isActive
      ? 'active'
      : 'normal';

  return (
    <Card
      size="small"
      style={style}
      title={
        <Space wrap>
          <span>{title || jobTypeLabel}</span>
          {job.targetLanguage && (
            <Tag color="blue">{job.targetLanguage.toUpperCase()}</Tag>
          )}
          {renderStatusTag()}
        </Space>
      }
      extra={
        isActive ? (
          <Popconfirm
            title={t('backgroundJobs.cancelConfirm')}
            onConfirm={handleCancel}
            okText={t('common.confirm')}
            cancelText={t('common.cancel')}
            destroyOnHidden
          >
            <Button
              size="small"
              danger
              icon={<StopOutlined />}
              loading={cancelling}
              disabled={isCancelling}
            >
              {isCancelling
                ? t('backgroundJobs.status.CANCELLING')
                : t('backgroundJobs.cancel')}
            </Button>
          </Popconfirm>
        ) : null
      }
    >
      <Progress percent={percent} status={progressStatus} />
      <Space size="large" wrap style={{ marginTop: 8 }}>
        <Text>
          {t('backgroundJobs.progress', {
            processed: job.processed,
            total: job.total,
          })}
        </Text>
        <Text type="success">
          {t('backgroundJobs.succeeded', { count: job.succeeded })}
        </Text>
        <Text type={job.failed > 0 ? 'danger' : 'secondary'}>
          {t('backgroundJobs.failed', { count: job.failed })}
        </Text>
      </Space>

      {isActive && (
        <div style={{ marginTop: 8 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('backgroundJobs.backgroundHint')}
          </Text>
        </div>
      )}

      {job.errorMessage && (
        <Alert
          type={job.status === 'FAILED' ? 'error' : 'warning'}
          showIcon
          style={{ marginTop: 12 }}
          message={job.errorMessage}
        />
      )}
    </Card>
  );
}
