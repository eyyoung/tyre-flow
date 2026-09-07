#!/usr/bin/env bash
# 查看生产服务器上 tyre-flow 各 systemd 单元的日志
#
# 用法:
#   bash prod-logs.sh <web|worker|signature> [since] [grep模式] [最多行数]
# 示例:
#   bash prod-logs.sh web                                   # 最近 1 小时，最后 200 行
#   bash prod-logs.sh web "2 hours ago" RoutePlanScheduler  # 只看调度器日志
#   bash prod-logs.sh worker "2026-09-07 00:00" "" 500      # 指定起始时间，不过滤，最后 500 行
#   bash prod-logs.sh status                                # 三个单元的运行状态
set -euo pipefail

UNIT_SHORT="${1:?用法: bash prod-logs.sh <web|worker|signature|status> [since] [grep模式] [最多行数]}"
SINCE="${2:-1 hour ago}"
PATTERN="${3:-}"
LINES="${4:-200}"

HOST="${DEPLOY_HOST:-root@8.148.203.142}"
KEY="${DEPLOY_KEY:-$HOME/.ssh/deploy.pem}"
SSH=(ssh -o StrictHostKeyChecking=accept-new -i "$KEY" "$HOST")

if [ "$UNIT_SHORT" = "status" ]; then
  "${SSH[@]}" "systemctl --no-pager --lines=0 status tyre-flow-web tyre-flow-worker tyre-flow-signature || true"
  exit 0
fi

case "$UNIT_SHORT" in
  web|worker|signature) UNIT="tyre-flow-$UNIT_SHORT" ;;
  *) echo "未知单元: $UNIT_SHORT（web|worker|signature|status）" >&2; exit 2 ;;
esac

REMOTE="journalctl -u $UNIT --since $(printf %q "$SINCE") --no-pager -o short-iso"
if [ -n "$PATTERN" ]; then
  REMOTE="$REMOTE | grep -a -- $(printf %q "$PATTERN")"
fi
REMOTE="$REMOTE | tail -n $LINES"

echo ">>> $UNIT since '$SINCE'${PATTERN:+, grep '$PATTERN'}, last $LINES lines" >&2
"${SSH[@]}" "$REMOTE"
