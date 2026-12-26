#!/bin/bash
# copies.sh <name> <token file of a filled account> <how many> <folder>: copies of a test account, one token file each
set -e
cd "$(dirname "$0")/../.."
N=$3; DIR=$4; mkdir -p "$DIR"
idof() { node -e 'console.log(JSON.parse(Buffer.from(process.argv[1].split(".")[1],"base64url")).userId)' "$1"; }
FROM=$(idof "$(cat "$2")")
for i in $(seq "$N"); do
  T=$(curl -s --noproxy '*' http://127.0.0.1:1901/api/test/create-user -H 'content-type: application/json' \
    -d "{\"email\":\"$1-$i-$RANDOM$RANDOM@test.local\",\"password\":\"TestPassword123!\"}" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).token))' 2>/dev/null)
  echo "$T" > "$DIR/$1-$i"
  U=$(idof "$T" 2>/dev/null)
  tools/mcp-on-log/server.sh sql "
    INSERT INTO operations (id, user_id, client_id, server_seq, action_type, op_type, entity_type, entity_id, entity_ids, payload, payload_bytes, vector_clock, schema_version, client_timestamp, received_at, is_payload_encrypted, sync_import_reason, repair_base_server_seq)
      SELECT gen_random_uuid()::text, $U, client_id, server_seq, action_type, op_type, entity_type, entity_id, entity_ids, payload, payload_bytes, vector_clock, schema_version, client_timestamp, received_at, is_payload_encrypted, sync_import_reason, repair_base_server_seq FROM operations WHERE user_id = $FROM;
    INSERT INTO user_sync_state (user_id, last_seq, latest_full_state_seq, latest_full_state_vector_clock, latest_state_replacement_seq)
      SELECT $U, last_seq, latest_full_state_seq, latest_full_state_vector_clock, latest_state_replacement_seq FROM user_sync_state WHERE user_id = $FROM"
done
