#!/usr/bin/env bash
# 在生产服务器上用 psql 执行本地 SQL 文件
#
# 用法:
#   bash prod-psql.sh <sql文件>          # 预览：psql 变量 apply=0，脚本内 \if :apply 分支不执行，事务回滚
#   bash prod-psql.sh <sql文件> --yes    # 执行：apply=1
#
# SQL 文件通过 stdin 喂给服务器上的 psql，psql 以 -X -v ON_ERROR_STOP=1 运行，任何错误立即中止。
# 连接串取自服务器 /opt/tyre-flow/shared/.env 的 DATABASE_URL，本机不需要也不应保存。
# 可用环境变量覆盖：DEPLOY_HOST、DEPLOY_KEY、REMOTE_ENV_FILE。
set -euo pipefail

SQL_FILE="${1:?用法: bash prod-psql.sh <sql文件> [--yes]}"
APPLY=0
if [ "${2:-}" = "--yes" ]; then
  APPLY=1
elif [ -n "${2:-}" ]; then
  echo "未知参数: $2（只支持 --yes）" >&2
  exit 2
fi

if [ ! -f "$SQL_FILE" ]; then
  echo "SQL 文件不存在: $SQL_FILE" >&2
  exit 2
fi

HOST="${DEPLOY_HOST:-root@8.148.203.142}"
KEY="${DEPLOY_KEY:-$HOME/.ssh/deploy.pem}"
ENV_FILE="${REMOTE_ENV_FILE:-/opt/tyre-flow/shared/.env}"

if [ "$APPLY" = 1 ]; then
  echo ">>> 执行模式 (apply=1): $SQL_FILE" >&2
else
  echo ">>> 预览模式 (apply=0): $SQL_FILE" >&2
fi

ssh -o StrictHostKeyChecking=accept-new -i "$KEY" "$HOST" \
  "set -a; . $ENV_FILE; set +a; psql \"\$DATABASE_URL\" -X -v ON_ERROR_STOP=1 -v apply=$APPLY" \
  < "$SQL_FILE"
