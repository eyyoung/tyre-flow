'use client';

import React from 'react';
import { Result, Spin } from 'antd';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/contexts/AuthContext';
import { MENU } from '@/lib/permissions';
import { StoreOperationGuide } from '@/components/guide/StoreOperationGuide';

export default function OperationGuidePage() {
  const t = useTranslations();
  const { can, loading } = useAuth();

  if (loading) {
    return (
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          minHeight: 320,
        }}
      >
        <Spin size="large" />
      </div>
    );
  }

  if (!can(MENU.STORES_IMPORT)) {
    return (
      <Result
        status="403"
        title={t('operationGuide.forbiddenTitle')}
        subTitle={t('operationGuide.forbiddenDesc')}
      />
    );
  }

  return <StoreOperationGuide mode="page" />;
}
