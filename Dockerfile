# syntax=docker/dockerfile:1.7-labs
FROM node:24-alpine
WORKDIR /app
RUN apk add --no-cache docker-cli
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY --parents packages/*/package.json apps/*/package.json simulators/*/package.json scenarios/package.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY . .
USER node
