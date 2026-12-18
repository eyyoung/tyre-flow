import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, standardMiddlewares } from '@/lib/middleware';
import {
  TransferRecordEditError,
  updateTransferRecordWeights,
} from '@/lib/transfer-record-edit';

// 手工修改单条转移记录的装车、卸车净重（折损自动等于两者之差）
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; recordId: string }> }
) {
  return withMiddlewares(request, standardMiddlewares, async (ctx) => {
    if (ctx.user?.role !== 'ADMIN') {
      return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }

    try {
      const { id, recordId } = await params;
      const body = await request.json();
      const result = await updateTransferRecordWeights(id, recordId, {
        loadingNetWeight: body.loadingNetWeight,
        unloadingNetWeight: body.unloadingNetWeight,
      });
      return NextResponse.json(result);
    } catch (error) {
      if (error instanceof TransferRecordEditError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      console.error('Error updating transfer record:', error);
      return NextResponse.json({ error: '修改转移记录失败' }, { status: 500 });
    }
  });
}
