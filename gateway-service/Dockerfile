# ---- build: compile TypeScript ----
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npx tsc -p tsconfig.build.json

# ---- runtime: production dependencies, the compiled code and the SQL migrations ----
FROM node:22-bookworm-slim
ENV PORT=3002 GATEWAY_PORT=3002
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
USER node
EXPOSE 3002

# The server. The same image also runs `node dist/migrate.js` and `node dist/webhooksRetry.js`:
# the npm scripts of the same names read ../.env, which does not exist in a container.
CMD ["node", "dist/server.js"]