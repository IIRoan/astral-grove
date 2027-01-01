#!/bin/sh
# Fills in nginx.conf.template from the environment and starts nginx.
set -eu
# nginx wants IPv6 DNS servers in brackets.
resolvers=$(awk '$1 == "nameserver" { printf "%s ", ($2 ~ /:/ ? "[" $2 "]" : $2) }' /etc/resolv.conf)
sed -e "s|\${PORT}|$PORT|g" -e "s|\${BACKEND_URL}|$BACKEND_URL|g" -e "s|\${NGINX_LOCAL_RESOLVERS}|$resolvers|g" \
    /etc/nginx/default.conf.template >/tmp/default.conf
exec nginx -c /etc/nginx/nginx.conf -e /dev/stderr -g 'daemon off;'
