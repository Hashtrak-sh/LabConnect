#!/bin/sh
# One-off, run by the `storage-init` service on every `up` (deploy/ec2/docker-compose.yml), safe to
# repeat: gives the single Garage node its place in the cluster layout, creates the files bucket
# and the application's access key, and lets that key read and write the bucket (and nothing
# else). Talks to Garage's admin API (inside Docker only) with the admin token.
# Needs: GARAGE_ADMIN_TOKEN, FILES_BUCKET, FILES_S3_ACCESS_KEY_ID, FILES_S3_SECRET_KEY.
set -eu

api=http://storage:3903/v2
call() { # call METHOD PATH [JSON]: prints the body, fails on an HTTP error
  if [ $# -ge 3 ]; then
    curl -fsS -X "$1" -H "Authorization: Bearer $GARAGE_ADMIN_TOKEN" -H 'Content-Type: application/json' --data "$3" "$api/$2"
  else
    curl -fsS -X "$1" -H "Authorization: Bearer $GARAGE_ADMIN_TOKEN" "$api/$2"
  fi
}
# The first "id" in a JSON body (node id, bucket id); Garage ids are hex.
first_id() { tr -d '\n ' | grep -o '"id":"[0-9a-f]*"' | head -n 1 | cut -d '"' -f 4; }

tries=0
until status=$(call GET GetClusterStatus 2>/dev/null); do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || { echo "storage-init: Garage did not answer in 60 seconds." >&2; exit 1; }
  sleep 1
done

# The layout: one node, one zone. Applied once; later runs find the role and leave it.
if printf '%s' "$status" | tr -d '\n ' | grep -q '"role":null'; then
  node=$(printf '%s' "$status" | first_id)
  [ -n "$node" ] || { echo "storage-init: no node id in the cluster status." >&2; exit 1; }
  version=$(printf '%s' "$status" | tr -d '\n ' | sed -n 's/.*"layoutVersion":\([0-9]*\).*/\1/p')
  # Capacity is what the layout may place on this node (bytes), not a quota: 20 GB.
  call POST UpdateClusterLayout "{\"roles\":[{\"id\":\"$node\",\"zone\":\"uat\",\"capacity\":20000000000,\"tags\":[]}]}" >/dev/null
  call POST ApplyClusterLayout "{\"version\":$((version + 1))}" >/dev/null
  echo "storage-init: cluster layout applied (version $((version + 1)))."
fi

if bucket=$(call GET "GetBucketInfo?globalAlias=$FILES_BUCKET" 2>/dev/null); then
  :
else
  bucket=$(call POST CreateBucket "{\"globalAlias\":\"$FILES_BUCKET\"}")
  echo "storage-init: bucket $FILES_BUCKET created."
fi
bucket_id=$(printf '%s' "$bucket" | first_id)
[ -n "$bucket_id" ] || { echo "storage-init: no id for bucket $FILES_BUCKET." >&2; exit 1; }

if ! call GET "GetKeyInfo?id=$FILES_S3_ACCESS_KEY_ID" >/dev/null 2>&1; then
  call POST ImportKey "{\"accessKeyId\":\"$FILES_S3_ACCESS_KEY_ID\",\"secretAccessKey\":\"$FILES_S3_SECRET_KEY\",\"name\":\"labconnect-app\"}" >/dev/null
  echo "storage-init: application key imported."
fi
call POST AllowBucketKey "{\"bucketId\":\"$bucket_id\",\"accessKeyId\":\"$FILES_S3_ACCESS_KEY_ID\",\"permissions\":{\"read\":true,\"write\":true,\"owner\":false}}" >/dev/null
echo "storage-init: ready (bucket $FILES_BUCKET)."
