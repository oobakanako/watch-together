FROM node:22-alpine AS runtime
# Stage only the interpreter and its dynamic libraries, preserving their paths.
RUN set -eu; mkdir -p /runtime/usr/local/bin; \
    cp /usr/local/bin/node /runtime/usr/local/bin/; \
    ldd /usr/local/bin/node | awk '{ for (i=1;i<=NF;i++) if ($i ~ /^\//) print $i }' | \
    sort -u | while read -r lib; do \
        mkdir -p "/runtime$(dirname "$lib")"; cp -L "$lib" "/runtime$lib"; \
    done

FROM scratch
COPY --from=runtime /runtime/ /
WORKDIR /app
COPY --chmod=0444 *.js *.mjs *.LICENSE config.default.jsonc package.json userscript.meta ./
COPY --chmod=0555 public/* ./public/
USER 1000:1000
EXPOSE 8089
CMD ["/usr/local/bin/node", "server.mjs"]
