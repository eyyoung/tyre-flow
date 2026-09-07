-- 只读查询模板
-- 运行: bash .claude/skills/prod-data/scripts/prod-psql.sh /tmp/xx.sql
-- 列名是 camelCase，必须双引号；时间列是 UTC。

\echo === 收集点 ===
select code, name, status, city, longitude, latitude, "createdAt"::date
from collection_points
order by code;

\echo === 某收集点门店概况 ===
select s.status,
       count(*)                                                   as n,
       count(*) filter (where s.longitude is null)                as no_coords,
       count(*) filter (where s.longitude = 0 and s.latitude = 0) as zero_coords,
       count(*) filter (where s."estimatedTravelMinutes" > 0)     as with_travel
from stores s
join collection_points cp on cp.id = s."collectionPointId"
where cp.code = 'AH-HF-001'
group by s.status
order by s.status;

-- 宽行用扩展显示
\x on
\echo === 单条记录 ===
select * from collection_points where code = 'AH-HF-001';
\x off
