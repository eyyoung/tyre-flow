import { NextRequest, NextResponse } from 'next/server';
import { withMiddlewares, adminMiddlewares } from '@/lib/middleware';
import { previewStoreImport } from '@/lib/store-import-service';

const MAX_FILES = 20;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['.xlsx', '.xls', '.csv'];

export async function POST(request: NextRequest) {
  return withMiddlewares(request, adminMiddlewares, async () => {
    try {
      const formData = await request.formData();
      const collectionPointId = String(formData.get('collectionPointId') || '').trim();
      const enableKeywordFilterRaw = formData.get('enableKeywordFilter');
      const enableKeywordFilter =
        enableKeywordFilterRaw === null
          ? true
          : String(enableKeywordFilterRaw).toLowerCase() !== 'false';

      if (!collectionPointId) {
        return NextResponse.json(
          { message: 'Collection point ID is required' },
          { status: 400 }
        );
      }

      const rawFiles = formData.getAll('files');
      const files = rawFiles.filter((f): f is File => f instanceof File && f.size > 0);

      if (files.length === 0) {
        return NextResponse.json(
          { message: 'Please upload at least one file' },
          { status: 400 }
        );
      }
      if (files.length > MAX_FILES) {
        return NextResponse.json(
          { message: `At most ${MAX_FILES} files can be uploaded at once` },
          { status: 400 }
        );
      }

      let totalBytes = 0;
      const uploadedFiles: Array<{ name: string; buffer: Buffer }> = [];

      for (const file of files) {
        const lower = file.name.toLowerCase();
        if (!ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
          return NextResponse.json(
            { message: `Unsupported file type: ${file.name}. Only .xlsx, .xls, .csv are allowed` },
            { status: 400 }
          );
        }
        totalBytes += file.size;
        if (totalBytes > MAX_TOTAL_BYTES) {
          return NextResponse.json(
            { message: 'Total upload size exceeds 50MB limit' },
            { status: 400 }
          );
        }
        const arrayBuffer = await file.arrayBuffer();
        uploadedFiles.push({
          name: file.name,
          buffer: Buffer.from(arrayBuffer),
        });
      }

      const result = await previewStoreImport({
        collectionPointId,
        files: uploadedFiles,
        enableKeywordFilter,
      });

      return NextResponse.json(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      console.error('Preview store import error:', error);
      const isClientError =
        message.includes('Collection point not found') ||
        message.includes('表头');
      return NextResponse.json({ message }, { status: isClientError ? 400 : 500 });
    }
  });
}
