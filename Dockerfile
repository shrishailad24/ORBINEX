FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV UV_THREADPOOL_SIZE=64

# Install Python 3 runtime and geospatial + optional Earth Engine dependencies for ORBINEX engine
RUN apk add --no-cache python3 py3-pip py3-numpy py3-pillow py3-scipy py3-reportlab py3-cryptography py3-cffi && \
    pip3 install --no-cache-dir --break-system-packages earthengine-api && \
    ln -sf /usr/bin/python3 /usr/bin/python

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/src/lib/satellite/*.py ./src/lib/satellite/
COPY --from=builder --chown=nextjs:nodejs /app/src/lib/gee/*.py ./src/lib/gee/
RUN mkdir -p /app/.cache && chown -R nextjs:nodejs /app/.cache

USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "server.js"]
