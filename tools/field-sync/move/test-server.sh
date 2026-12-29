#!/bin/bash
# Restarts the trial's server for the rehearsal: accounts may move from version 20.9.0 on.
cd "$(dirname "$0")/../../.."
tools/field-sync/server.sh stop
FIELD_SYNC_MOVE_ACCOUNTS=100% FIELD_SYNC_MOVE_FROM=20.9.0 tools/field-sync/server.sh start 2>&1 | tail -1
