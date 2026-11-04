ARG NODE_IMAGE
FROM ${NODE_IMAGE} AS tooling
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/banking/package.json apps/banking/package.json
COPY apps/university-tuition/package.json apps/university-tuition/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile

FROM tooling AS services-build
COPY tsconfig.services.json ./
COPY packages/runtime packages/runtime
COPY packages/contracts packages/contracts
COPY apps/banking/src apps/banking/src
COPY apps/university-tuition/src apps/university-tuition/src
RUN pnpm build:services

FROM tooling AS production-dependencies
RUN CI=true pnpm install --prod --frozen-lockfile --filter ibanking

FROM ${NODE_IMAGE} AS service-runtime
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=production-dependencies /workspace/node_modules ./node_modules
COPY --from=services-build /workspace/dist/packages ./dist/packages
USER node

FROM service-runtime AS banking
COPY --from=services-build /workspace/dist/apps/banking ./dist/apps/banking
COPY apps/banking/migrations apps/banking/migrations
CMD ["node", "dist/apps/banking/src/main.js"]

FROM service-runtime AS university
COPY --from=services-build /workspace/dist/apps/university-tuition ./dist/apps/university-tuition
COPY apps/university-tuition/migrations apps/university-tuition/migrations
CMD ["node", "dist/apps/university-tuition/src/main.js"]

FROM tooling AS web
COPY packages/contracts/payment-terms.ts packages/contracts/payment-terms.ts
COPY apps/web apps/web
RUN pnpm --filter @ibanking/web build
WORKDIR /workspace/apps/web
RUN mkdir -p node_modules/.vite-temp && chown node:node node_modules/.vite-temp
USER node
