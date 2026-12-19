// Next.js Instrumentation - runs when the server starts
// https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation

export async function register() {
  // 只在服务端运行
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    if (process.env.ISCC_EXPORT_WORKER === 'true') {
      const [{ startIsccExportWorker }, { startBackgroundJobWorker }] = await Promise.all([
        import('./lib/iscc-export-worker'),
        import('./lib/background-job-worker'),
      ]);
      startIsccExportWorker();
      startBackgroundJobWorker();
      return;
    }

    // 动态导入以避免在客户端加载
    const { startRoutePlanScheduler } = await import('./lib/route-plan-scheduler');
    startRoutePlanScheduler();

    // 便于本地开发单进程联调后台地理编码/翻译任务
    if (process.env.ENABLE_INLINE_BACKGROUND_WORKERS === 'true') {
      const { startBackgroundJobWorker } = await import('./lib/background-job-worker');
      startBackgroundJobWorker();
    }
  }
}
