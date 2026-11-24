#!/bin/sh
set -eu

for var in REDIS_HEALTH_PASSWORD REDIS_VERIFICATION_PASSWORD REDIS_PAYMENT_PASSWORD REDIS_ACCOUNT_PASSWORD REDIS_READ_PASSWORD; do
  eval "val=\${$var:-}"
  if [ -z "$val" ]; then
    echo "FATAL: Missing required Redis ACL environment variable: $var" >&2
    exit 1
  fi
done

ACL_FILE="/tmp/users.acl"
umask 077
cat > "$ACL_FILE" <<EOF
user default off
user health_probe on >${REDIS_HEALTH_PASSWORD} ~ -@all +ping +quit
user verification_svc on >${REDIS_VERIFICATION_PASSWORD} ~otp:* -@all +get +set +del +unlink +exists +pttl +ttl +expire +pexpire +hget +hset +hgetall +hincrby +eval +evalsha +script +info +ping +select +quit
user payment_svc on >${REDIS_PAYMENT_PASSWORD} ~ratelimit:otp:* -@all +get +set +del +unlink +exists +zadd +zrem +zremrangebyscore +zcard +zcount +expire +pexpire +pttl +eval +evalsha +script +info +select +ping +quit
user account_svc on >${REDIS_ACCOUNT_PASSWORD} ~ratelimit:login:* -@all +get +set +del +unlink +exists +zadd +zrem +zremrangebyscore +zcard +zcount +expire +pexpire +pttl +eval +evalsha +script +info +select +ping +quit
user durability_reader on >${REDIS_READ_PASSWORD} ~otp:challenge:* ~ratelimit:* -@all +hget +hgetall +pttl +ttl +exists +type +zcard +zcount +zrange +scan +info +ping +select +quit
EOF

exec redis-server /etc/redis/redis.conf --aclfile "$ACL_FILE" --maxmemory "${REDIS_MAXMEMORY:-128mb}" --dir /tmp
