---
name: prod-data
description: 查询、修改、修复或调试 tyre-flow 线上生产数据库（阿里云 RDS PostgreSQL）和生产服务器日志。触发场景：线上数据 / 生产数据 / prod DB、收集点或门店的迁移与清理、翻译写入、系统配置改值、看 journalctl 日志、排查路径规划调度器或 ISCC 导出问题。
---

# 线上数据操作与调试

## 1. 环境

| 项目 | 值 |
|---|---|
| 服务器 | `root@8.148.203.142`，密钥 `~/.ssh/deploy.pem`，Debian 12 |
| 应用目录 | `/opt/tyre-flow`（`current/` 当前版本，`shared/.env` 环境变量，`shared/data/iscc-exports/` ISCC 导出文件） |
| 数据库 | 阿里云 RDS PostgreSQL 17，只能从服务器访问；连接串在 `/opt/tyre-flow/shared/.env` 的 `DATABASE_URL` |
| systemd 单元 | `tyre-flow-web`（Next.js，含路径规划调度器）、`tyre-flow-worker`（ISCC 导出）、`tyre-flow-signature`（签名服务） |
| Schema 管理 | 没有 `_prisma_migrations` 表，部署脚本执行 `prisma db push`；加列需随代码部署，不要手工 DDL |

## 2. 执行方式：脚本由用户用 `!` 运行

自动模式的分类器会拦截 Claude 直接执行的 ssh + psql / journalctl 命令，**不要反复尝试**。标准流程：

1. 用 Write 工具把 SQL 写到 scratchpad，再 `cp` 到短路径 `/tmp/<名字>.sql`（`!` 里路径太长会换行导致失败）。
2. 把命令交给用户运行：
   ```
   ! bash .claude/skills/prod-data/scripts/prod-psql.sh /tmp/xx.sql          # 预览：事务回滚
   ! bash .claude/skills/prod-data/scripts/prod-psql.sh /tmp/xx.sql --yes    # 执行：提交
   ```
3. 用户运行后输出会出现在对话里，逐项核对预览再给 `--yes` 命令。
4. 写操作完成后，把做了什么、影响行数、遗留事项记到记忆里（memory）。

`prod-psql.sh` 把 SQL 文件通过 stdin 喂给服务器上的 psql，并传入 `-v apply=0/1`，脚本里用 `\if :apply` 区分预览和执行。

查看日志：
```
! bash .claude/skills/prod-data/scripts/prod-logs.sh web "2 hours ago" RoutePlanScheduler 300
! bash .claude/skills/prod-data/scripts/prod-logs.sh worker "today"
```
参数：单元（web/worker/signature）、since（journalctl 语法）、grep 模式（可空）、最多行数（默认 200）。

首次连接或服务器重装后 host key 会变，脚本已带 `-o StrictHostKeyChecking=accept-new`；如果报 host key 不匹配，用 Edit 工具删掉 `~/.ssh/known_hosts` 里的旧行（`ssh-keygen -R` 也会被拦截）。

## 3. SQL 脚本规范

模板在 `templates/`：`read.sql` 只读，`write.sql` 带预览/执行。写脚本必须：

- `begin;` 开头；只读部分先打印「写入前」；`\if :apply` 内执行并打印「执行后」，`commit;`；`\else rollback;`。
- 用 `do $$ ... raise exception ... $$` 做断言：目标行数必须精确、编码/状态符合预期、改码无冲突、无级联阻塞。任何断言失败都中止整个事务。
- 每段用 `\echo === 标题 ===`，宽行用 `\x on` / `\x off`。
- 只改必要的列，同时更新 `"updatedAt" = now()`。
- 危险操作（删除、跨收集点迁移）加「今天之前创建的行数应为 0」之类的范围守卫。

## 4. 数据模型速查

- 表名 snake_case 复数：`collection_points`、`stores`、`vehicles`、`users`、`user_collection_points`、`signature_files`、`system_configs`、`factories`、`ledger_tasks`、`transfer_tasks`、`collection_records`、`transfer_records`、`iscc_export_jobs`。
- 列名是 camelCase，SQL 里必须双引号：`"collectionPointId"`、`"estimatedTravelMinutes"`、`"createdAt"`、`"businessLicense"`。
- 主键是 Prisma cuid（25 位、以 `c` 开头），SQL 插入必须自己生成：`'c' || substr(md5(random()::text || clock_timestamp()::text), 1, 24)`。
- 时间列是无时区 timestamp，存的是 UTC；北京时间 = 值 + 8 小时。
- 翻译列（`nameTranslations` 等）是 jsonb，格式 `{"en": "..."}`，目前所有收集点只有 `en`。未翻译时存的是 JSON `null` 而不是 SQL NULL，判断要用 `jsonb_typeof(col) = 'null'`。
- 门店编码 `<收集点编码>-IMP<时间戳36进制><序号>`，收集点编码如 `AH-HF-001`、`JX-JDZ-002`。跨收集点迁移门店时要重写前缀并检查唯一冲突。
- 状态枚举：收集点/车辆 `ACTIVE|DISABLED`；门店 `ACTIVE|DISABLED`；任务 `PENDING|PROCESSING|COMPLETED|FAILED`。
- 级联：删收集点会级联删 stores、vehicles、user_collection_points、iscc_export_jobs；`ledger_tasks`、`transfer_tasks` 没有级联，存在时删除会报错。删门店级联 collection_records，但 `signature_files` 不级联，要手工删。ISCC 任务行删掉后 `shared/data/iscc-exports/<jobId>/` 目录不会自动清。
- 营业执照去重只在同一收集点内做，跨点迁移后可能出现重复执照。
- 系统配置 `system_configs(key, value)` 全是字符串，见 `src/app/api/settings/route.ts` 里的默认值表。

## 5. 高危操作前必看

- **先关自动路径规划**：`tyre-flow-web` 内的调度器每 60 秒扫描「非虚拟、ACTIVE、有坐标、行程为 0」的门店并自动规划。清零行程、批量导入、修收集点坐标之前先把系统配置 `route_plan_scheduler_enabled` 置为 `false`（系统设置页开关，或 `queries/route-plan.sql` 里的 upsert），做完再打开。
- 收集点坐标必须是真实值。占位坐标（如 `1,1`）会让整批门店规划失败；2026-09-07 之前的旧版本还会把失败门店的坐标清成 `(0,0)`。
- 迁移或清零后，被搁置的门店（`routePlanFailCount >= 3`）需要重新地理编码才会再进队列。
- 转移任务/台账任务编号按日期区间取最大序号，删除任务后再生成不会撞号，但不要手工改 `taskNo`。

## 6. 常用查询

- `queries/overview.sql`：所有收集点的门店数、坐标/行程状态、车辆数、任务数。
- `queries/route-plan.sql`：调度器开关、待规划/搁置门店、按收集点统计，以及关/开开关的 upsert 语句。

## 7. 已做过的线上数据操作

- 2026-09-05：芜湖 2021 家门店从 AH-HF-001 迁到 AH-MAS-001（编码片段 `IMPMTOAQLJ`）。
- 2026-09-07：乐平 JX-JDZ-001 的 3116 家门店迁到景德镇 JX-JDZ-002 并清零行程；随后删除乐平收集点及 1843 家测试门店；写入霍邱 AH-LA-001、景德镇 JX-JDZ-002 的英文翻译。

GUI 排查可以开隧道：`ssh -N -L 15432:<RDS主机>:5432 -i ~/.ssh/deploy.pem root@8.148.203.142`，RDS 主机从服务器 `.env` 的 `DATABASE_URL` 里取，然后 DBeaver / Prisma Studio 连 `localhost:15432`。
