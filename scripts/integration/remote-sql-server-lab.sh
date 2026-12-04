#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux ]]

lab=$(mktemp -d)
bin="$RUNNER_TEMP/stackforge-s3-fixture"
network=stackforge-remote-recovery
sql=stackforge-recovery-sql
storage=stackforge-recovery-s3
sql_host=sql-recovery.stackforge.test
storage_host=s3-recovery.stackforge.test
sql_image=mcr.microsoft.com/mssql/server:2022-latest
bucket=stackforge-acceptance
random_secret() { openssl rand -hex 20; }
export MSSQL_SA_PASSWORD="Lab1!$(random_secret)"
export MINIO_ROOT_USER=fixtureadministrator
export MINIO_ROOT_PASSWORD=$(random_secret)
export SF_SQL_STORAGE_SECRET=$(random_secret)
export SF_APP_STORAGE_SECRET=$(random_secret)
for value in "$MSSQL_SA_PASSWORD" "$MINIO_ROOT_PASSWORD" "$SF_SQL_STORAGE_SECRET" "$SF_APP_STORAGE_SECRET"; do
  echo "::add-mask::$value"
done
cleanup() {
  docker rm -fv "$sql" "$storage" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf -- "$lab"
}
trap cleanup EXIT
mkdir -p "$lab/sql" "$lab/s3/CAs" "$lab/mc/certs/CAs"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=StackForge recovery acceptance CA' \
  -keyout "$lab/ca.key" -out "$lab/ca.crt" 2>/dev/null
issue() {
  local host=$1 directory=$2 key=$3 cert=$4
  openssl req -new -nodes -newkey rsa:2048 -subj "/CN=$host" -keyout "$directory/$key" -out "$directory/request.csr" 2>/dev/null
  printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\n' "$host" > "$directory/extensions"
  openssl x509 -req -in "$directory/request.csr" -CA "$lab/ca.crt" -CAkey "$lab/ca.key" -CAcreateserial \
    -days 1 -extfile "$directory/extensions" -out "$directory/$cert"
}
issue "$sql_host" "$lab/sql" tls.key tls.crt
issue "$storage_host" "$lab/s3" private.key public.crt
cp "$lab/ca.crt" "$lab/mc/certs/CAs/fixture.crt"
cp "$lab/ca.crt" "$lab/sql/fixture.crt"
cat > "$lab/sql/mssql.conf" <<EOF
[network]
tlscert = /fixture/tls.crt
tlskey = /fixture/tls.key
tlsprotocols = 1.2
forceencryption = 1
EOF
sudo chown 10001 "$lab/sql/tls.key"
sudo chmod 600 "$lab/sql/tls.key"
docker network create "$network" >/dev/null
docker run -d --name "$storage" --network "$network" --network-alias "$storage_host" \
  -p 127.0.0.1:19443:19443 -e MINIO_ROOT_USER -e MINIO_ROOT_PASSWORD \
  -v "$lab/s3:/certs:ro" -v "$bin/minio:/minio:ro" --entrypoint /minio ubuntu:24.04 \
  server --certs-dir /certs --address :19443 /data >/dev/null
printf '127.0.0.1 %s\n' "$storage_host" | sudo tee -a /etc/hosts >/dev/null
if ! curl --noproxy '*' --cacert "$lab/ca.crt" --fail --retry 25 --retry-delay 1 --retry-all-errors --max-time 3 \
  "https://$storage_host:19443/minio/health/ready"; then
  docker logs --tail=30 "$storage" >&2
  exit 1
fi
export MC_HOST_fixture="https://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@$storage_host:19443"
mc() {
  "$bin/mc" --config-dir "$lab/mc" "$@"
}
mc mb "fixture/$bucket"
mc version enable "fixture/$bucket"
mc mb fixture/stackforge-public-fixture
mc version enable fixture/stackforge-public-fixture
mc anonymous set download fixture/stackforge-public-fixture
cat > "$lab/mc/engine.json" <<EOF
{"Version":"2012-10-17","Statement":[
  {"Effect":"Allow","Action":["s3:GetBucketLocation","s3:ListBucket","s3:ListBucketMultipartUploads"],"Resource":["arn:aws:s3:::$bucket"]},
  {"Effect":"Allow","Action":["s3:PutObject","s3:AbortMultipartUpload","s3:ListMultipartUploadParts"],"Resource":["arn:aws:s3:::$bucket/fixture/backup/*"]},
  {"Effect":"Allow","Action":["s3:GetObject"],"Resource":["arn:aws:s3:::$bucket/fixture/*"]}]}
EOF
cat > "$lab/mc/app.json" <<EOF
{"Version":"2012-10-17","Statement":[
  {"Effect":"Allow","Action":["s3:GetBucketVersioning","s3:GetBucketPolicy"],"Resource":["arn:aws:s3:::$bucket","arn:aws:s3:::stackforge-public-fixture"]},
  {"Effect":"Allow","Action":["s3:GetObject","s3:GetObjectVersion","s3:DeleteObjectVersion"],"Resource":["arn:aws:s3:::$bucket/fixture/*"]},
  {"Effect":"Allow","Action":["s3:DeleteObject"],"Resource":["arn:aws:s3:::$bucket/fixture/*"],"Condition":{"StringLike":{"s3:VersionId":"*-*-*-*-*"}}},
  {"Effect":"Allow","Action":["s3:PutObject"],"Resource":["arn:aws:s3:::$bucket/fixture/restore/*"]}]}
EOF
mc admin user add fixture enginefixture "$SF_SQL_STORAGE_SECRET"
mc admin user add fixture appfixture "$SF_APP_STORAGE_SECRET"
mc admin policy create fixture engine-fixture "$lab/mc/engine.json"
mc admin policy create fixture app-fixture "$lab/mc/app.json"
mc admin policy attach fixture engine-fixture --user enginefixture
mc admin policy attach fixture app-fixture --user appfixture

docker pull "$sql_image"
docker run -d --name "$sql" --network "$network" --network-alias "$sql_host" --network-alias wrong-recovery.stackforge.test \
  -e ACCEPT_EULA=Y -e MSSQL_PID=Developer -e MSSQL_SA_PASSWORD -v "$lab/sql:/fixture:ro" \
  -v "$lab/sql/mssql.conf:/var/opt/mssql/mssql.conf:ro" \
  -v "$lab/ca.crt:/var/opt/mssql/security/ca-certificates/fixture.crt:ro" "$sql_image" >/dev/null
docker exec --user root "$sql" sh -c 'cp /fixture/fixture.crt /usr/local/share/ca-certificates/fixture.crt && update-ca-certificates' >/dev/null
export SF_SQL_CONTAINER=$sql SF_SQL_HOST=$sql_host SF_OBJECT_ENDPOINT="https://$storage_host:19443" SF_OBJECT_CA="$lab/ca.crt"
node scripts/integration/remote-sql-server-recovery.mjs
if [[ -n "$(mc ls --recursive --versions "fixture/$bucket/fixture")" ]]; then
  echo 'Expected only the integration scratch bucket and no completed recovery object versions.' >&2
  exit 1
fi
