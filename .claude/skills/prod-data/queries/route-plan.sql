-- 路径规划调度器状态（只读部分 + 可选的开关写入）
-- 只看状态: bash .claude/skills/prod-data/scripts/prod-psql.sh .claude/skills/prod-data/queries/route-plan.sql
-- 关闭调度器: 复制本文件到 /tmp/rp-off.sql，把下面 :apply 段里的 value 改成想要的值，再加 --yes 运行
--
-- 依赖 stores."routePlanFailCount" / "routePlanLastError" 列（2026-09-07 提交 a9c40d4 引入，需部署后才有）。
-- 调度器逻辑见 src/lib/route-plan-scheduler.ts：
--   待规划 = 非虚拟 + ACTIVE + 坐标非空非 0 + 行程 0 + routePlanFailCount < 3
--   搁置   = 行程 0 + routePlanFailCount >= 3（需重新地理编码才会再进队列）

\echo === 调度器开关（缺省视为 true） ===
select key, value, "updatedAt" from system_configs where key = 'route_plan_scheduler_enabled';

\echo === 待规划 / 搁置 门店按收集点统计 ===
select cp.code, cp.name,
       count(*) filter (where s."isVirtual" = false and s.status = 'ACTIVE'
                          and s.longitude is not null and s.longitude <> 0
                          and s.latitude  is not null and s.latitude  <> 0
                          and s."estimatedTravelMinutes" = 0
                          and s."routePlanFailCount" < 3)                   as pending,
       count(*) filter (where s."estimatedTravelMinutes" = 0
                          and s."routePlanFailCount" >= 3)                  as exhausted,
       count(*) filter (where s.longitude = 0 and s.latitude = 0)           as zero_coords,
       count(*) filter (where s."estimatedTravelMinutes" > 0)               as done
from collection_points cp
left join stores s on s."collectionPointId" = cp.id
group by cp.code, cp.name
order by cp.code;

\echo === 最近失败原因 Top 10 ===
select "routePlanLastError", count(*)
from stores
where "routePlanLastError" is not null and "estimatedTravelMinutes" = 0
group by 1 order by 2 desc limit 10;

\if :apply
\echo === 写入调度器开关 ===
begin;
insert into system_configs (id, key, value, description, category, "updatedAt")
values ('c' || substr(md5(random()::text || clock_timestamp()::text), 1, 24),
        'route_plan_scheduler_enabled', 'false',
        '自动路径规划调度器开关（true/false）', 'route_plan', now())
on conflict (key) do update
  set value = excluded.value, "updatedAt" = now();
select key, value, "updatedAt" from system_configs where key = 'route_plan_scheduler_enabled';
commit;
\echo === 已提交；调度器最迟在下一个批次结束时停止 ===
\endif
