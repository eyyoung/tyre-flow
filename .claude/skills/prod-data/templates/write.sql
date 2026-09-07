-- 写操作模板：预览 / 执行两段式
-- 预览: bash .claude/skills/prod-data/scripts/prod-psql.sh /tmp/xx.sql        （apply=0，回滚）
-- 执行: bash .claude/skills/prod-data/scripts/prod-psql.sh /tmp/xx.sql --yes  （apply=1，提交）
--
-- 规则：
--   1. 先把目标放进临时表，用 do 块断言行数、编码、状态精确符合预期，不符合就 raise exception 中止
--   2. 打印「写入前」，\if :apply 内执行并打印「执行后」
--   3. 只改必要的列，同时更新 "updatedAt"
--   4. 删除/迁移类操作加范围守卫（例如：今天之前创建的行数应为 0）

begin;

-- 1) 定位目标
create temp table target as
select id, code, name, status
from collection_points
where code = 'XX-XXX-001';

do $$
declare n int;
begin
  select count(*) into n from target;
  if n <> 1 then
    raise exception '匹配到 % 行目标（应为 1），中止', n;
  end if;
end $$;

-- 2) 写入前
\x on
\echo === 写入前 ===
select * from target;
\x off

\echo === 关联数据（用于判断影响范围） ===
select 'stores' as tbl, count(*) from stores where "collectionPointId" in (select id from target)
union all select 'vehicles', count(*) from vehicles where "collectionPointId" in (select id from target)
union all select 'ledger_tasks (无级联)', count(*) from ledger_tasks where "collectionPointId" in (select id from target)
union all select 'transfer_tasks (无级联)', count(*) from transfer_tasks where "collectionPointId" in (select id from target);

-- 3) 执行
\if :apply
\echo === 执行 ===
update collection_points
set status = 'DISABLED',
    "updatedAt" = now()
where id in (select id from target);

\echo === 执行后 ===
select code, name, status, "updatedAt" from collection_points where id in (select id from target);

commit;
\echo === 已提交 ===
\else
rollback;
\echo === 预览模式，已回滚，未改动数据。确认无误后加 --yes 执行 ===
\endif
