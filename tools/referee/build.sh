#!/bin/bash
# Puts the referee's hook into a checkout of one way and builds it.
#   tools/referee/build.sh <checkout> today|field|simple
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$1"
cp "$HERE/app-hook.ts" src/app/field-sync/bench/referee.ts
cp "$HERE/bench.providers.ts" src/app/field-sync/bench/bench.providers.ts
# Only the version with P7's mailbox has this service.
if [ -d src/app/features/tasks/agent-mailbox ]; then
  sed -i "1i import { AgentMailboxService } from '../../features/tasks/agent-mailbox/agent-mailbox.service';" src/app/field-sync/bench/referee.ts
  sed -i "s/^const SERVICES = {/&\n  mailbox: AgentMailboxService,/" src/app/field-sync/bench/referee.ts
fi
ISSUES=plugins/issue-provider/plugin-issue-provider-adapter.service
if [ -f "src/app/$ISSUES.ts" ]; then
  sed -i "1i import { PluginIssueProviderAdapterService } from '../../$ISSUES';" src/app/field-sync/bench/referee.ts
  sed -i "s/^const SERVICES = {/&\n  pluginIssues: PluginIssueProviderAdapterService,/" src/app/field-sync/bench/referee.ts
fi
npm run env >/dev/null
npx ng build --configuration "productionWeb,$2SyncBench" --output-path ".tmp/bench/$2SyncBench"
