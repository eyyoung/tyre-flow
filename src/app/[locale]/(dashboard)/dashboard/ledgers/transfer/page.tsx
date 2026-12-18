'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Card,
  Table,
  Button,
  Space,
  Tag,
  Select,
  Modal,
  Form,
  InputNumber,
  Typography,
  Popconfirm,
  Descriptions,
  Spin,
  Progress,
  App,
  DatePicker,
  Result,
  Row,
  Col,
  Statistic,
  Alert,
} from 'antd';
import {
  PlusOutlined,
  PlayCircleOutlined,
  DownloadOutlined,
  DeleteOutlined,
  ReloadOutlined,
  SwapOutlined,
  EyeOutlined,
  CheckCircleOutlined,
  EditOutlined,
} from '@ant-design/icons';
import { useTranslations, useLocale } from 'next-intl';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { useCollectionPoint } from '@/contexts/CollectionPointContext';
import { useAuth } from '@/contexts/AuthContext';
import { TRANSFER_TASK } from '@/lib/permissions';
import { getStaggeredWorkdayEndDate } from '@/lib/staggered-workdays';
import {
  MAX_MANUAL_LOSS_RATIO,
  UNLOADING_TOTAL_TOLERANCE,
  getUnloadingTotalRange,
} from '@/lib/transfer-rules';

const { Title, Text } = Typography;
const { RangePicker } = DatePicker;

interface TransferTask {
  id: string;
  taskNo: string;
  startDate: string;
  endDate: string;
  targetTonnage: number;
  targetLoss: number | null;
  actualTonnage: number | null;
  unloadingTonnage: number | null;
  totalLoss: number | null;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  collectionPoint: {
    id: string;
    name: string;
    code: string;
  };
  factory?: {
    id: string;
    name: string;
  } | null;
  _count: {
    transferRecords: number;
  };
}

interface FactoryOption {
  id: string;
  name: string;
}

interface TransferRecord {
  id: string;
  recordNo: string;
  transferDate: string;
  tireCount: number;
  loadingNetWeight: number;
  grossWeight: number;
  tareWeight: number;
  unloadingNetWeight: number;
  loss: number;
  weighbridgeNo: string | null;
  editedAt: string | null;
  vehicle: { plateNumber: string };
}

interface RecordEditValues {
  loadingNetWeight: number | null;
  unloadingNetWeight: number | null;
  loss: number | null;
}

interface GenerationSummary {
  totalRecords: number;
  totalLoadingWeight: number;
  totalUnloadingWeight: number;
  totalLoss: number;
  vehiclesCount: number;
}

interface InventorySummary {
  collectionPointId: string;
  startDate: string;
  endDate: string;
  openingStockWeight: number;
  inboundWeight: number;
  transferredWeight: number;
  availableWeight: number;
}

export default function TransferLedgerPage() {
  const t = useTranslations();
  const locale = useLocale();
  const { message, modal } = App.useApp();
  const { currentCollectionPoint } = useCollectionPoint();
  const { can } = useAuth();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<TransferTask[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [modalVisible, setModalVisible] = useState(false);
  const [creating, setCreating] = useState(false);
  const [successModalVisible, setSuccessModalVisible] = useState(false);
  const [generationSummary, setGenerationSummary] = useState<GenerationSummary | null>(null);
  const [detailModalVisible, setDetailModalVisible] = useState(false);
  const [selectedTask, setSelectedTask] = useState<TransferTask | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [transferRecords, setTransferRecords] = useState<TransferRecord[]>([]);
  const [recordsTotal, setRecordsTotal] = useState(0);
  const [recordPage, setRecordPage] = useState(1);
  const [recordPageSize, setRecordPageSize] = useState(20);
  const [factories, setFactories] = useState<FactoryOption[]>([]);
  const [inventory, setInventory] = useState<InventorySummary | null>(null);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [editingRecord, setEditingRecord] = useState<TransferRecord | null>(null);
  const [savingRecord, setSavingRecord] = useState(false);
  const [form] = Form.useForm();
  const [editForm] = Form.useForm<RecordEditValues>();
  const targetTonnageValue = Form.useWatch('targetTonnage', form);
  const targetLossValue = Form.useWatch('targetLoss', form);
  const selectedDateRange = Form.useWatch('dateRange', form);
  const selectedStartDate = selectedDateRange?.[0]?.format('YYYY-MM-DD');
  const selectedEndDate = selectedDateRange?.[1]?.format('YYYY-MM-DD');

  // 格式化数字，添加千分位
  const formatNumber = (num: number, precision = 2) => {
    return num.toLocaleString('zh-CN', { minimumFractionDigits: precision, maximumFractionDigits: precision });
  };

  const formatWeightTons = (weightKg: number, precision = 2) => {
    return `${formatNumber(weightKg / 1000, precision)} t`;
  };

  // 手填折损时的装车净重合计区间（吨）：卸车净重合计在目标 ±3% 内浮动，上限不超过可转移库存
  const formatLoadingTotalRange = (targetTons: number, lossTons: number) => {
    const lossKg = Math.round((lossTons * 1000) / 10) * 10;
    const range = getUnloadingTotalRange(Math.round((targetTons * 1000) / 10) * 10);
    const maxLoadingKg = inventory
      ? Math.min(range.max + lossKg, inventory.availableWeight)
      : range.max + lossKg;
    return `${formatNumber((range.min + lossKg) / 1000)} ~ ${formatNumber(maxLoadingKg / 1000)}`;
  };

  const fetchData = useCallback(async () => {
    if (!currentCollectionPoint) return;
    
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: page.toString(),
        pageSize: pageSize.toString(),
        status: statusFilter,
        collectionPointId: currentCollectionPoint.id,
      });

      const response = await fetch(`/api/transfer-tasks?${params}`);
      const result = await response.json();

      if (response.ok) {
        setData(result.data);
        setTotal(result.total);
      } else {
        message.error(result.message || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, statusFilter, currentCollectionPoint, t, message]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    fetch('/api/factories?all=true')
      .then((res) => res.json())
      .then((result) => {
        if (result.data) setFactories(result.data);
      })
      .catch(() => {});
  }, []);

  // 当收集点变化时，重置页码
  useEffect(() => {
    setPage(1);
  }, [currentCollectionPoint]);

  useEffect(() => {
    const processingTasks = data.filter((t) => t.status === 'PROCESSING');
    if (processingTasks.length > 0) {
      const timer = setInterval(() => {
        fetchData();
      }, 3000);
      return () => clearInterval(timer);
    }
  }, [data, fetchData]);

  const handleAdd = () => {
    setInventory(null);
    setModalVisible(true);
  };

  useEffect(() => {
    if (
      !modalVisible ||
      !currentCollectionPoint ||
      !selectedStartDate ||
      !selectedEndDate
    ) {
      setInventory(null);
      setInventoryLoading(false);
      return;
    }

    const controller = new AbortController();

    const fetchInventory = async () => {
      setInventoryLoading(true);
      try {
        const params = new URLSearchParams({
          startDate: selectedStartDate,
          endDate: selectedEndDate,
        });
        const response = await fetch(
          `/api/collection-points/${currentCollectionPoint.id}/inventory?${params}`,
          { signal: controller.signal }
        );
        const result = await response.json();

        if (response.ok) {
          setInventory(result.data);
        } else {
          setInventory(null);
          message.error(result.error || t('common.error'));
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        setInventory(null);
        message.error(t('common.error'));
      } finally {
        if (!controller.signal.aborted) {
          setInventoryLoading(false);
        }
      }
    };

    fetchInventory();

    return () => controller.abort();
  }, [modalVisible, currentCollectionPoint, selectedStartDate, selectedEndDate, t, message]);

  useEffect(() => {
    if (!modalVisible || !inventory) return;
    form.validateFields(['targetTonnage']).catch(() => {});
  }, [form, inventory, modalVisible]);

  // Modal 打开动画完成后设置默认值
  const handleModalAfterOpenChange = (open: boolean) => {
    if (open) {
      const defaultStartDate = dayjs().startOf('month');
      const defaultEndDate = currentCollectionPoint
        ? dayjs(
            getStaggeredWorkdayEndDate(
              defaultStartDate.toDate(),
              dayjs().endOf('month').toDate(),
              `${currentCollectionPoint.code}:${currentCollectionPoint.id}`
            )
          )
        : dayjs().endOf('month');

      form.setFieldsValue({
        dateRange: [defaultStartDate, defaultEndDate],
        targetTonnage: 30, // 默认目标重量 30 吨
      });
    }
  };

  const handleCreate = async () => {
    if (!currentCollectionPoint) {
      message.warning(t('ledgers.selectCollectionPointRequired'));
      return;
    }
    
    try {
      const values = await form.validateFields();
      const [startDate, endDate] = values.dateRange;

      setCreating(true);

      const response = await fetch('/api/transfer-tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          collectionPointId: currentCollectionPoint.id,
          startDate: startDate.format('YYYY-MM-DD'),
          endDate: endDate.format('YYYY-MM-DD'),
          targetTonnage: Math.round(values.targetTonnage * 1000),
          targetLoss:
            values.targetLoss === undefined || values.targetLoss === null
              ? null
              : Math.round(values.targetLoss * 1000),
          factoryId: values.factoryId,
        }),
      });

      const result = await response.json();

      if (response.ok) {
        setModalVisible(false);
        setGenerationSummary(result.summary);
        setSuccessModalVisible(true);
        fetchData();
      } else {
        message.error(result.error || t('common.error'));
      }
    } catch {
      // 表单验证失败
    } finally {
      setCreating(false);
    }
  };

  const handleGenerate = async (id: string, force = false) => {
    try {
      const response = await fetch(
        `/api/transfer-tasks/${id}/generate${force ? '?force=1' : ''}`,
        { method: 'POST' }
      );

      const result = await response.json();

      if (response.ok) {
        setGenerationSummary(result.summary);
        setSuccessModalVisible(true);
        fetchData();
      } else if (response.status === 409 && result.requiresConfirm) {
        // 有手工修改过的记录：确认后才覆盖
        modal.confirm({
          title: t('ledgers.regenerateOverwriteTitle'),
          content: result.error,
          okText: t('ledgers.regenerateOverwriteOk'),
          okButtonProps: { danger: true },
          cancelText: t('common.cancel'),
          onOk: () => handleGenerate(id, true),
        });
      } else {
        message.error(result.error || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    }
  };

  const openRecordEditor = (record: TransferRecord) => {
    setEditingRecord(record);
    editForm.setFieldsValue({
      loadingNetWeight: record.loadingNetWeight,
      unloadingNetWeight: record.unloadingNetWeight,
      loss: record.loss,
    });
  };

  // 折损 = 装车 − 卸车：改装车或卸车时重算折损，改折损时按卸车 + 折损重算装车
  const handleRecordEditChange = (changed: Partial<RecordEditValues>, all: RecordEditValues) => {
    if ('loss' in changed) {
      if (all.unloadingNetWeight != null && all.loss != null) {
        editForm.setFieldsValue({ loadingNetWeight: all.unloadingNetWeight + all.loss });
      }
    } else if (all.loadingNetWeight != null && all.unloadingNetWeight != null) {
      editForm.setFieldsValue({ loss: all.loadingNetWeight - all.unloadingNetWeight });
    }
  };

  const handleSaveRecord = async () => {
    if (!editingRecord || !selectedTask) return;
    let values: RecordEditValues;
    try {
      values = await editForm.validateFields();
    } catch {
      return;
    }

    setSavingRecord(true);
    try {
      const response = await fetch(
        `/api/transfer-tasks/${selectedTask.id}/records/${editingRecord.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            loadingNetWeight: values.loadingNetWeight,
            unloadingNetWeight: values.unloadingNetWeight,
          }),
        }
      );
      const result = await response.json();
      if (!response.ok) {
        message.error(result.error || t('common.error'));
        return;
      }

      setTransferRecords((records) =>
        records.map((r) => (r.id === result.record.id ? result.record : r))
      );
      setSelectedTask((task) => (task ? { ...task, ...result.task } : task));
      setEditingRecord(null);
      message.success(t('common.success'));
      fetchData();
    } catch {
      message.error(t('common.error'));
    } finally {
      setSavingRecord(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const response = await fetch(`/api/transfer-tasks/${id}`, { method: 'DELETE' });
      const result = await response.json();

      if (response.ok) {
        message.success(t('common.success'));
        fetchData();
      } else {
        message.error(result.error || t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    }
  };

  const handleExport = async (id: string) => {
    try {
      const response = await fetch(`/api/transfer-tasks/${id}/export?lang=${locale}`);

      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        // 从响应头获取文件名
        const contentDisposition = response.headers.get('Content-Disposition');
        let fileName = `${t('ledgers.transferLedger')}_${new Date().toISOString().slice(0, 10)}.xlsx`;
        if (contentDisposition) {
          const match = contentDisposition.match(/filename\*=UTF-8''(.+)/);
          if (match) {
            fileName = decodeURIComponent(match[1]);
          }
        }
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);
      } else {
        message.error(t('common.error'));
      }
    } catch {
      message.error(t('common.error'));
    }
  };

  const fetchTransferRecords = useCallback(async (taskId: string, page: number, pageSize: number) => {
    try {
      const response = await fetch(
        `/api/transfer-tasks/${taskId}/records?page=${page}&pageSize=${pageSize}`
      );
      const data = await response.json();
      if (response.ok) {
        setTransferRecords(data.data);
        setRecordsTotal(data.total);
      }
    } catch {
      message.error('获取转移记录失败');
    }
  }, [message]);

  const handleViewDetail = async (task: TransferTask) => {
    setSelectedTask(task);
    setDetailModalVisible(true);
    setDetailLoading(true);
    setRecordPage(1);

    try {
      await fetchTransferRecords(task.id, 1, recordPageSize);
    } catch {
      message.error('获取记录失败');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleRecordPageChange = (newPage: number, newPageSize: number) => {
    setRecordPage(newPage);
    setRecordPageSize(newPageSize);
    if (selectedTask) {
      fetchTransferRecords(selectedTask.id, newPage, newPageSize);
    }
  };

  const getStatusTag = (status: string) => {
    const statusMap: Record<string, { color: string; text: string }> = {
      PENDING: { color: 'default', text: t('ledgers.statusPending') },
      PROCESSING: { color: 'processing', text: t('ledgers.statusProcessing') },
      COMPLETED: { color: 'success', text: t('ledgers.statusCompleted') },
      FAILED: { color: 'error', text: t('ledgers.statusFailed') },
    };
    const { color, text } = statusMap[status] || statusMap.PENDING;
    return <Tag color={color}>{text}</Tag>;
  };

  const formatDateRange = (startDate: string, endDate: string) => {
    return `${dayjs(startDate).format('YYYY-MM-DD')} ~ ${dayjs(endDate).format('YYYY-MM-DD')}`;
  };

  const columns: ColumnsType<TransferTask> = [
    {
      title: t('ledgers.taskNo'),
      dataIndex: 'taskNo',
      key: 'taskNo',
      width: 260,
      ellipsis: true,
    },
    {
      title: t('ledgers.dateRange'),
      key: 'dateRange',
      width: 200,
      render: (_, record) => formatDateRange(record.startDate, record.endDate),
    },
    {
      title: t('ledgers.factory'),
      key: 'factory',
      width: 140,
      render: (_, record) => record.factory?.name || '-',
    },
    {
      title: `${t('ledgers.transferTargetWeight')}(t)`,
      dataIndex: 'targetTonnage',
      key: 'targetTonnage',
      width: 130,
      render: (v) => formatNumber(v / 1000),
    },
    {
      title: `${t('ledgers.loadingNetWeight')}(t)`,
      dataIndex: 'actualTonnage',
      key: 'actualTonnage',
      width: 130,
      render: (v) => (v !== null ? formatNumber(v / 1000) : '-'),
    },
    {
      title: `${t('ledgers.unloadingNetWeight')}(t)`,
      dataIndex: 'unloadingTonnage',
      key: 'unloadingTonnage',
      width: 140,
      render: (v) => (v !== null ? formatNumber(v / 1000) : '-'),
    },
    {
      title: `${t('ledgers.loss')}(t)`,
      dataIndex: 'totalLoss',
      key: 'totalLoss',
      width: 100,
      render: (v) => (v !== null ? formatNumber(v / 1000, 3) : '-'),
    },
    {
      title: t('ledgers.status'),
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status) => getStatusTag(status),
    },
    {
      title: t('ledgers.transferRecords'),
      dataIndex: ['_count', 'transferRecords'],
      key: 'transferRecords',
      width: 100,
      align: 'center',
    },
    {
      title: t('common.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 160,
      render: (date) => dayjs(date).format('YYYY-MM-DD HH:mm'),
    },
    {
      title: t('common.actions'),
      key: 'actions',
      width: 280,
      fixed: 'right',
      render: (_, record) => (
        <Space size="small" wrap>
          <Button
            type="link"
            size="small"
            icon={<EyeOutlined />}
            onClick={() => handleViewDetail(record)}
            disabled={record.status !== 'COMPLETED'}
          >
            {t('common.view')}
          </Button>
          {can(TRANSFER_TASK.CREATE) && (
            <Button
              type="link"
              size="small"
              icon={<PlayCircleOutlined />}
              onClick={() => handleGenerate(record.id)}
              disabled={record.status === 'PROCESSING'}
            >
              {t('ledgers.generateTransfer')}
            </Button>
          )}
          <Button
            type="link"
            size="small"
            icon={<DownloadOutlined />}
            onClick={() => handleExport(record.id)}
            disabled={record.status !== 'COMPLETED'}
          >
            {t('ledgers.exportExcel')}
          </Button>
          {can(TRANSFER_TASK.DELETE) && (
            <Popconfirm
              title="确定要删除此任务吗？"
              onConfirm={() => handleDelete(record.id)}
              okText={t('common.confirm')}
              cancelText={t('common.cancel')}
              destroyOnHidden
            >
              <Button
                type="link"
                size="small"
                danger
                icon={<DeleteOutlined />}
                disabled={record.status === 'PROCESSING'}
              />
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  const transferColumns: ColumnsType<TransferRecord> = [
    {
      title: t('ledgers.recordNo'),
      dataIndex: 'recordNo',
      key: 'recordNo',
      width: 260,
      render: (v, record) => (
        <Space size={4}>
          <span>{v}</span>
          {record.editedAt && <Tag color="orange">{t('ledgers.recordEdited')}</Tag>}
        </Space>
      ),
    },
    {
      title: t('ledgers.transferDate'),
      dataIndex: 'transferDate',
      key: 'transferDate',
      width: 120,
      render: (v) => dayjs(v).format('YYYY-MM-DD'),
    },
    { title: t('vehicles.plateNumber'), dataIndex: ['vehicle', 'plateNumber'], key: 'vehicle', width: 110 },
    { title: t('ledgers.tireCount'), dataIndex: 'tireCount', key: 'tireCount', width: 100, align: 'right', render: (v) => v.toLocaleString() },
    {
      title: `${t('ledgers.loadingNetWeight')}(kg)`,
      dataIndex: 'loadingNetWeight',
      key: 'loadingNetWeight',
      width: 140,
      align: 'right',
      render: (v) => Math.round(v).toLocaleString(),
    },
    {
      title: `${t('ledgers.grossWeight')}(kg)`,
      dataIndex: 'grossWeight',
      key: 'grossWeight',
      width: 130,
      align: 'right',
      render: (v) => Math.round(v).toLocaleString(),
    },
    {
      title: `${t('ledgers.tareWeight')}(kg)`,
      dataIndex: 'tareWeight',
      key: 'tareWeight',
      width: 120,
      align: 'right',
      render: (v) => Math.round(v).toLocaleString(),
    },
    {
      title: `${t('ledgers.unloadingNetWeight')}(kg)`,
      dataIndex: 'unloadingNetWeight',
      key: 'unloadingNetWeight',
      width: 140,
      align: 'right',
      render: (v) => Math.round(v).toLocaleString(),
    },
    {
      title: `${t('ledgers.loss')}(kg)`,
      dataIndex: 'loss',
      key: 'loss',
      width: 100,
      align: 'right',
      render: (v) => formatNumber(v, 2),
    },
    { title: t('ledgers.weighbridgeNo'), dataIndex: 'weighbridgeNo', key: 'weighbridgeNo', width: 160, ellipsis: true },
    ...(can(TRANSFER_TASK.EDIT)
      ? [
          {
            title: t('common.actions'),
            key: 'actions',
            width: 110,
            fixed: 'right' as const,
            render: (_: unknown, record: TransferRecord) => (
              <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openRecordEditor(record)}>
                {t('ledgers.editRecordWeights')}
              </Button>
            ),
          },
        ]
      : []),
  ];

  return (
    <div>
      <Title level={4} style={{ marginBottom: 24 }}>
        <SwapOutlined style={{ marginRight: 8 }} />
        {t('ledgers.transferTitle')}
      </Title>

      <Card variant="borderless">
        <Space style={{ marginBottom: 16 }} wrap>
          <Select
            placeholder={t('ledgers.status')}
            value={statusFilter || undefined}
            onChange={setStatusFilter}
            style={{ width: 120 }}
            allowClear
            options={[
              { value: 'PENDING', label: t('ledgers.statusPending') },
              { value: 'PROCESSING', label: t('ledgers.statusProcessing') },
              { value: 'COMPLETED', label: t('ledgers.statusCompleted') },
              { value: 'FAILED', label: t('ledgers.statusFailed') },
            ]}
          />
          <Button icon={<ReloadOutlined />} onClick={() => fetchData()}>
            {t('common.refresh')}
          </Button>
          {can(TRANSFER_TASK.CREATE) && (
            <Button type="primary" icon={<PlusOutlined />} onClick={handleAdd}>
              {t('ledgers.createTransferTask')}
            </Button>
          )}
        </Space>

        <Table
          columns={columns}
          dataSource={data}
          rowKey="id"
          loading={loading}
          scroll={{ x: 1540 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (total) => t('common.total', { count: total }),
            onChange: (page, pageSize) => {
              setPage(page);
              setPageSize(pageSize);
            },
          }}
        />
      </Card>

      <Modal
        title={t('ledgers.createTransferTask')}
        open={modalVisible}
        onOk={handleCreate}
        onCancel={() => setModalVisible(false)}
        confirmLoading={creating}
        okButtonProps={{ disabled: inventoryLoading }}
        destroyOnHidden
        afterOpenChange={handleModalAfterOpenChange}
        okText={creating ? '生成中...' : t('common.confirm')}
      >
        {modalVisible && (
          <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
            <Form.Item
              name="dateRange"
              label={t('ledgers.dateRange')}
              rules={[{ required: true, message: '请选择时间范围' }]}
            >
              <RangePicker style={{ width: '100%' }} />
            </Form.Item>
            <Spin spinning={inventoryLoading}>
              {inventory ? (
                <Descriptions
                  size="small"
                  bordered
                  column={2}
                  style={{ marginBottom: 16 }}
                >
                  <Descriptions.Item label={t('ledgers.openingStock')}>
                    {formatWeightTons(inventory.openingStockWeight)}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('ledgers.periodInbound')}>
                    {formatWeightTons(inventory.inboundWeight)}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('ledgers.periodTransferred')}>
                    {formatWeightTons(inventory.transferredWeight)}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('ledgers.availableTransferWeight')}>
                    <Text strong type={inventory.availableWeight > 0 ? undefined : 'danger'}>
                      {formatWeightTons(inventory.availableWeight)}
                    </Text>
                  </Descriptions.Item>
                </Descriptions>
              ) : (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 16 }}
                  message={t('ledgers.inventorySelectDateHint')}
                />
              )}
            </Spin>
            <Form.Item
              name="factoryId"
              label={t('ledgers.factory')}
              rules={[{ required: true, message: t('ledgers.selectFactory') }]}
            >
              <Select
                placeholder={t('ledgers.selectFactory')}
                options={factories.map((f) => ({ value: f.id, label: f.name }))}
                showSearch
                optionFilterProp="label"
              />
            </Form.Item>
            {/* 外层只负责标签和提示；内层 noStyle 的 Form.Item 直接绑定 InputNumber，表单值才是数字而不是输入框里的字符串 */}
            <Form.Item
              label={t('ledgers.transferTargetWeight')}
              required
              extra={
                <>
                  <div>{t('ledgers.transferTargetTolerance', { percent: UNLOADING_TOTAL_TOLERANCE * 100 })}</div>
                  {inventory && (
                    <div>{`${t('ledgers.availableTransferWeight')}: ${formatWeightTons(inventory.availableWeight)}`}</div>
                  )}
                </>
              }
            >
              <Space.Compact>
                <Form.Item
                  name="targetTonnage"
                  noStyle
                  dependencies={['targetLoss']}
                  rules={[
                    { required: true, message: t('ledgers.transferTargetWeightRequired') },
                    {
                      validator: async (_, value) => {
                        if (!inventory || value === undefined || value === null) {
                          return;
                        }
                        // 库存按装车净重扣减：装车 = 卸车 + 折损
                        const loss = form.getFieldValue('targetLoss') ?? 0;
                        if ((value + loss) * 1000 > inventory.availableWeight) {
                          throw new Error(
                            t(loss ? 'ledgers.transferLoadingExceedsInventory' : 'ledgers.transferExceedsInventory')
                          );
                        }
                      },
                    },
                  ]}
                >
                  <InputNumber
                    min={0.01}
                    max={inventory ? Math.max(0, inventory.availableWeight / 1000) : 999999}
                    step={0.1}
                    precision={2}
                    style={{ width: 160 }}
                  />
                </Form.Item>
                <Button disabled style={{ pointerEvents: 'none' }}>t (吨)</Button>
              </Space.Compact>
            </Form.Item>
            <Form.Item
              label={t('ledgers.transferTargetLoss')}
              extra={
                targetLossValue != null && targetTonnageValue != null
                  ? `${t('ledgers.transferLoadingTotal')}: ${formatLoadingTotalRange(targetTonnageValue, targetLossValue)} t`
                  : t('ledgers.transferTargetLossHint')
              }
            >
              <Space.Compact>
                <Form.Item
                  name="targetLoss"
                  noStyle
                  dependencies={['targetTonnage']}
                  rules={[
                    {
                      validator: async (_, value) => {
                        const target = form.getFieldValue('targetTonnage');
                        if (value == null || target == null) return;
                        if (value > target * MAX_MANUAL_LOSS_RATIO) {
                          throw new Error(
                            t('ledgers.transferLossTooLarge', { percent: MAX_MANUAL_LOSS_RATIO * 100 })
                          );
                        }
                      },
                    },
                  ]}
                >
                  <InputNumber min={0} step={0.01} precision={2} style={{ width: 160 }} />
                </Form.Item>
                <Button disabled style={{ pointerEvents: 'none' }}>t (吨)</Button>
              </Space.Compact>
            </Form.Item>
          </Form>
        )}
      </Modal>

      <Modal
        title={
          <Space>
            <CheckCircleOutlined style={{ color: '#52c41a' }} />
            {t('ledgers.generateSuccess')}
          </Space>
        }
        open={successModalVisible}
        onOk={() => setSuccessModalVisible(false)}
        onCancel={() => setSuccessModalVisible(false)}
        footer={[
          <Button key="ok" type="primary" onClick={() => setSuccessModalVisible(false)}>
            {t('common.confirm')}
          </Button>,
        ]}
        width={600}
      >
        {generationSummary && (
          <Result
            status="success"
            title={t('ledgers.generateSuccess')}
            subTitle={t('ledgers.generateSummary')}
            extra={
              <Row gutter={[16, 16]} style={{ marginTop: 24 }}>
                <Col span={12}>
                  <Statistic title={t('ledgers.totalRecords')} value={generationSummary.totalRecords} suffix="条" />
                </Col>
                <Col span={12}>
                  <Statistic title={t('ledgers.vehiclesCount')} value={generationSummary.vehiclesCount} suffix="辆" />
                </Col>
                <Col span={8}>
                  <Statistic
                    title={t('ledgers.totalLoadingWeight')}
                    value={generationSummary.totalLoadingWeight / 1000}
                    precision={2}
                    suffix="t"
                  />
                </Col>
                <Col span={8}>
                  <Statistic
                    title={t('ledgers.totalUnloadingWeight')}
                    value={generationSummary.totalUnloadingWeight / 1000}
                    precision={2}
                    suffix="t"
                  />
                </Col>
                <Col span={8}>
                  <Statistic
                    title={t('ledgers.totalLoss')}
                    value={generationSummary.totalLoss / 1000}
                    precision={3}
                    suffix="t"
                    valueStyle={{ color: '#ff4d4f' }}
                  />
                </Col>
              </Row>
            }
          />
        )}
      </Modal>

      <Modal
        title={t('ledgers.transferTitle')}
        open={detailModalVisible}
        onCancel={() => setDetailModalVisible(false)}
        footer={null}
        width={1500}
        destroyOnHidden
        centered
      >
        {selectedTask && (
          <Spin spinning={detailLoading}>
            <Descriptions bordered size="small" column={4} style={{ marginBottom: 16 }}>
              <Descriptions.Item label={t('ledgers.taskNo')}>{selectedTask.taskNo}</Descriptions.Item>
              <Descriptions.Item label={t('ledgers.collectionPoint')}>
                {selectedTask.collectionPoint.name}
              </Descriptions.Item>
              <Descriptions.Item label={t('ledgers.factory')}>
                {selectedTask.factory?.name || '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('ledgers.dateRange')}>
                {formatDateRange(selectedTask.startDate, selectedTask.endDate)}
              </Descriptions.Item>
              <Descriptions.Item label={t('ledgers.status')}>{getStatusTag(selectedTask.status)}</Descriptions.Item>
              <Descriptions.Item label={`${t('ledgers.transferTargetWeight')}(t)`}>{formatNumber(selectedTask.targetTonnage / 1000)}</Descriptions.Item>
              <Descriptions.Item label={`${t('ledgers.transferTargetLoss')}(t)`}>
                {selectedTask.targetLoss !== null ? formatNumber(selectedTask.targetLoss / 1000) : t('ledgers.transferLossAuto')}
              </Descriptions.Item>
              <Descriptions.Item label={`${t('ledgers.loadingNetWeight')}(t)`}>
                {selectedTask.actualTonnage !== null ? formatNumber(selectedTask.actualTonnage / 1000) : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={`${t('ledgers.unloadingNetWeight')}(t)`}>
                {selectedTask.unloadingTonnage !== null ? formatNumber(selectedTask.unloadingTonnage / 1000) : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={`${t('ledgers.loss')}(t)`}>
                {selectedTask.totalLoss !== null ? formatNumber(selectedTask.totalLoss / 1000, 3) : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="完成度">
                {selectedTask.unloadingTonnage !== null && (
                  <Progress
                    percent={Math.min(
                      100,
                      Math.round((selectedTask.unloadingTonnage / selectedTask.targetTonnage) * 100)
                    )}
                    size="small"
                    style={{ width: 100 }}
                  />
                )}
              </Descriptions.Item>
              <Descriptions.Item label="完成时间">
                {selectedTask.completedAt
                  ? dayjs(selectedTask.completedAt).format('YYYY-MM-DD HH:mm')
                  : '-'}
              </Descriptions.Item>
            </Descriptions>

            <Table
              columns={transferColumns}
              dataSource={transferRecords}
              rowKey="id"
              size="small"
              scroll={{ x: 1600, y: 'calc(100vh - 450px)' }}
              pagination={{
                current: recordPage,
                pageSize: recordPageSize,
                total: recordsTotal,
                showSizeChanger: true,
                showTotal: (total) => t('common.total', { count: total }),
                pageSizeOptions: ['10', '20', '50', '100'],
                onChange: handleRecordPageChange,
              }}
            />

            <div style={{ marginTop: 16, textAlign: 'right' }}>
              <Button
                type="primary"
                icon={<DownloadOutlined />}
                onClick={() => handleExport(selectedTask.id)}
              >
                {t('ledgers.exportExcel')}
              </Button>
            </div>
          </Spin>
        )}
      </Modal>

      <Modal
        title={t('ledgers.editRecordWeights')}
        open={editingRecord !== null}
        onOk={handleSaveRecord}
        onCancel={() => setEditingRecord(null)}
        confirmLoading={savingRecord}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        destroyOnHidden
      >
        {editingRecord && (
          <>
            <Descriptions size="small" column={2} style={{ marginBottom: 16 }}>
              <Descriptions.Item label={t('ledgers.recordNo')} span={2}>{editingRecord.recordNo}</Descriptions.Item>
              <Descriptions.Item label={t('ledgers.transferDate')}>
                {dayjs(editingRecord.transferDate).format('YYYY-MM-DD')}
              </Descriptions.Item>
              <Descriptions.Item label={t('vehicles.plateNumber')}>{editingRecord.vehicle.plateNumber}</Descriptions.Item>
            </Descriptions>
            <Alert type="info" showIcon style={{ marginBottom: 16 }} message={t('ledgers.editRecordHint')} />
            <Form
              form={editForm}
              layout="vertical"
              onValuesChange={handleRecordEditChange}
            >
              <Form.Item
                name="loadingNetWeight"
                label={`${t('ledgers.loadingNetWeight')}(kg)`}
                rules={[{ required: true }]}
              >
                <InputNumber min={1} precision={0} style={{ width: '100%' }} />
              </Form.Item>
              <Form.Item
                name="unloadingNetWeight"
                label={`${t('ledgers.unloadingNetWeight')}(kg)`}
                dependencies={['loadingNetWeight']}
                rules={[
                  { required: true },
                  ({ getFieldValue }) => ({
                    validator: async (_, value) => {
                      const loadingWeight = getFieldValue('loadingNetWeight');
                      if (value != null && loadingWeight != null && value > loadingWeight) {
                        throw new Error(t('ledgers.recordLossNegative'));
                      }
                    },
                  }),
                ]}
              >
                <InputNumber min={1} precision={0} style={{ width: '100%' }} />
              </Form.Item>
              <Form.Item
                name="loss"
                label={`${t('ledgers.loss')}(kg)`}
                dependencies={['loadingNetWeight', 'unloadingNetWeight']}
                rules={[
                  { required: true },
                  {
                    validator: async (_, value) => {
                      if (value != null && value < 0) {
                        throw new Error(t('ledgers.recordLossNegative'));
                      }
                    },
                  },
                ]}
              >
                <InputNumber precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Form>
          </>
        )}
      </Modal>
    </div>
  );
}
