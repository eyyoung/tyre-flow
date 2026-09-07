-- 线上数据总览（只读）
-- 运行: bash .claude/skills/prod-data/scripts/prod-psql.sh .claude/skills/prod-data/queries/overview.sql

\echo === 收集点与门店 ===
select cp.code, cp.name, cp.status, cp.city,
       case when cp.longitude is null then 'null'
            when cp.longitude between 73 and 136 and cp.latitude between 3 and 54 then 'ok'
            else 'BAD ' || cp.longitude || ',' || cp.latitude end          as cp_coords,
       count(s.id)                                                          as stores,
       count(s.id) filter (where s.status = 'ACTIVE')                       as active,
       count(s.id) filter (where s."isVirtual")                             as virtual,
       count(s.id) filter (where s.longitude is null)                       as no_coords,
       count(s.id) filter (where s.longitude = 0 and s.latitude = 0)        as zero_coords,
       count(s.id) filter (where s."estimatedTravelMinutes" > 0)            as with_travel,
       count(s.id) filter (where s.status = 'ACTIVE' and not s."isVirtual"
                             and s.longitude is not null and s.longitude <> 0
                             and s."estimatedTravelMinutes" = 0)            as travel_pending
from collection_points cp
left join stores s on s."collectionPointId" = cp.id
group by cp.id, cp.code, cp.name, cp.status, cp.city, cp.longitude, cp.latitude
order by cp.code;

\echo === 车辆 / 任务 / ISCC 导出 ===
select cp.code,
       (select count(*) from vehicles v where v."collectionPointId" = cp.id)          as vehicles,
       (select count(*) from ledger_tasks t where t."collectionPointId" = cp.id)      as ledger_tasks,
       (select count(*) from transfer_tasks t where t."collectionPointId" = cp.id)    as transfer_tasks,
       (select count(*) from iscc_export_jobs j where j."collectionPointId" = cp.id)  as iscc_jobs,
       (select count(*) from user_collection_points u where u."collectionPointId" = cp.id) as users
from collection_points cp
order by cp.code;

\echo === 翻译状态（JSON null 视为未翻译） ===
select code, name,
       jsonb_typeof("nameTranslations")        <> 'null' and "nameTranslations"        is not null as name_ok,
       jsonb_typeof("companyNameTranslations") <> 'null' and "companyNameTranslations" is not null as company_ok,
       jsonb_typeof("addressTranslations")     <> 'null' and "addressTranslations"     is not null as address_ok,
       jsonb_typeof("cityTranslations")        <> 'null' and "cityTranslations"        is not null as city_ok
from collection_points
order by code;

\echo === 系统配置 ===
select key, value, "updatedAt" from system_configs order by key;
