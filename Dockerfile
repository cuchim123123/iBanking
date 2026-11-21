ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE} AS tooling
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/runtime/package.json packages/runtime/package.json
COPY apps/banking/package.json apps/banking/package.json
COPY apps/tuition/package.json apps/tuition/package.json
COPY apps/student-management/package.json apps/student-management/package.json
COPY apps/account-service/package.json apps/account-service/package.json
COPY apps/verification-service/package.json apps/verification-service/package.json
COPY apps/ledger-service/package.json apps/ledger-service/package.json
COPY apps/payment-service/package.json apps/payment-service/package.json
COPY apps/notification-service/package.json apps/notification-service/package.json
COPY apps/history-projection-service/package.json apps/history-projection-service/package.json
COPY apps/reconciliation-service/package.json apps/reconciliation-service/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/university-web/package.json apps/university-web/package.json
RUN pnpm install --frozen-lockfile

FROM tooling AS services-build
COPY tsconfig.base.json tsconfig.services.json ./
COPY packages/contracts packages/contracts
COPY packages/runtime packages/runtime
COPY apps/banking/prisma apps/banking/prisma
COPY apps/banking/tsconfig.json apps/banking/tsconfig.build.json apps/banking/
COPY apps/banking/src apps/banking/src
COPY apps/tuition/prisma apps/tuition/prisma
COPY apps/tuition/tsconfig.json apps/tuition/tsconfig.build.json apps/tuition/
COPY apps/tuition/src apps/tuition/src
COPY apps/student-management/prisma apps/student-management/prisma
COPY apps/student-management/tsconfig.json apps/student-management/tsconfig.build.json apps/student-management/
COPY apps/student-management/src apps/student-management/src

COPY apps/account-service/prisma apps/account-service/prisma
COPY apps/account-service/tsconfig.json apps/account-service/tsconfig.build.json apps/account-service/
COPY apps/account-service/src apps/account-service/src
COPY apps/verification-service/prisma apps/verification-service/prisma
COPY apps/verification-service/tsconfig.json apps/verification-service/tsconfig.build.json apps/verification-service/
COPY apps/verification-service/src apps/verification-service/src
COPY apps/ledger-service/prisma apps/ledger-service/prisma
COPY apps/ledger-service/tsconfig.json apps/ledger-service/tsconfig.build.json apps/ledger-service/
COPY apps/ledger-service/src apps/ledger-service/src
COPY apps/payment-service/prisma apps/payment-service/prisma
COPY apps/payment-service/tsconfig.json apps/payment-service/tsconfig.build.json apps/payment-service/
COPY apps/payment-service/src apps/payment-service/src
COPY apps/notification-service/prisma apps/notification-service/prisma
COPY apps/notification-service/tsconfig.json apps/notification-service/tsconfig.build.json apps/notification-service/
COPY apps/notification-service/src apps/notification-service/src
COPY apps/history-projection-service/tsconfig.json apps/history-projection-service/tsconfig.build.json apps/history-projection-service/
COPY apps/history-projection-service/src apps/history-projection-service/src
COPY apps/reconciliation-service/prisma apps/reconciliation-service/prisma
COPY apps/reconciliation-service/tsconfig.json apps/reconciliation-service/tsconfig.build.json apps/reconciliation-service/
COPY apps/reconciliation-service/src apps/reconciliation-service/src

RUN pnpm prisma:generate
RUN pnpm build:services
RUN echo '{"name":"@ibanking/runtime","main":"./index.js"}' > dist/packages/runtime/package.json && \
    echo '{"name":"@ibanking/contracts","main":"./index.js"}' > dist/packages/contracts/package.json

FROM tooling AS production-dependencies
RUN CI=true pnpm install --prod --frozen-lockfile

ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE} AS service-runtime
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=production-dependencies /workspace/node_modules ./node_modules
COPY --from=services-build /workspace/node_modules/@prisma/client-banking ./node_modules/@prisma/client-banking
COPY --from=services-build /workspace/node_modules/@prisma/client-tuition ./node_modules/@prisma/client-tuition
COPY --from=services-build /workspace/node_modules/@prisma/client-student ./node_modules/@prisma/client-student
COPY --from=services-build /workspace/node_modules/@prisma/client-account ./node_modules/@prisma/client-account
COPY --from=services-build /workspace/node_modules/@prisma/client-ledger ./node_modules/@prisma/client-ledger
COPY --from=services-build /workspace/node_modules/@prisma/client-verification ./node_modules/@prisma/client-verification
COPY --from=services-build /workspace/node_modules/@prisma/client-payment ./node_modules/@prisma/client-payment
COPY --from=services-build /workspace/node_modules/@prisma/client-reconciliation ./node_modules/@prisma/client-reconciliation
COPY --from=services-build /workspace/node_modules/@prisma/client-notification ./node_modules/@prisma/client-notification
COPY --from=services-build /workspace/dist/packages ./dist/packages
COPY packages/contracts/proto /workspace/packages/contracts/proto
RUN rm -rf ./node_modules/@ibanking && mkdir -p ./node_modules/@ibanking && \
    ln -s /workspace/dist/packages/runtime ./node_modules/@ibanking/runtime && \
    ln -s /workspace/dist/packages/contracts ./node_modules/@ibanking/contracts
USER node

FROM service-runtime AS banking
COPY --from=services-build /workspace/dist/apps/banking ./dist/apps/banking
COPY apps/banking/migrations apps/banking/migrations
CMD ["node", "dist/apps/banking/src/main.js"]

FROM service-runtime AS tuition
COPY --from=services-build /workspace/dist/apps/tuition ./dist/apps/tuition
COPY apps/tuition/migrations apps/tuition/migrations
CMD ["node", "dist/apps/tuition/src/main.js"]

FROM service-runtime AS student
COPY --from=services-build /workspace/dist/apps/student-management ./dist/apps/student-management
COPY apps/student-management/migrations apps/student-management/migrations
CMD ["node", "dist/apps/student-management/src/main.js"]

FROM service-runtime AS account-service
COPY --from=services-build /workspace/dist/apps/account-service ./dist/apps/account-service
COPY apps/account-service/migrations apps/account-service/migrations
CMD ["node", "dist/apps/account-service/src/main.js"]

FROM service-runtime AS verification-service
COPY --from=services-build /workspace/dist/apps/verification-service ./dist/apps/verification-service
COPY apps/verification-service/src/verification/infrastructure/persistence/migrations apps/verification-service/src/verification/infrastructure/persistence/migrations
CMD ["node", "dist/apps/verification-service/src/main.js"]

FROM service-runtime AS ledger-service
COPY --from=services-build /workspace/dist/apps/ledger-service ./dist/apps/ledger-service
COPY apps/ledger-service/src/ledger/infrastructure/persistence/migrations apps/ledger-service/src/ledger/infrastructure/persistence/migrations
CMD ["node", "dist/apps/ledger-service/src/main.js"]

FROM service-runtime AS payment-service
COPY --from=services-build /workspace/dist/apps/payment-service ./dist/apps/payment-service
COPY apps/payment-service/src/payment/infrastructure/persistence/migrations apps/payment-service/src/payment/infrastructure/persistence/migrations
CMD ["node", "dist/apps/payment-service/src/main.js"]

FROM service-runtime AS notification-service
COPY --from=services-build /workspace/dist/apps/notification-service ./dist/apps/notification-service
COPY apps/notification-service/src/notification/infrastructure/persistence/migrations apps/notification-service/src/notification/infrastructure/persistence/migrations
CMD ["node", "dist/apps/notification-service/src/main.js"]

FROM service-runtime AS history-projection-service
COPY --from=services-build /workspace/dist/apps/history-projection-service ./dist/apps/history-projection-service
CMD ["node", "dist/apps/history-projection-service/src/main.js"]

FROM service-runtime AS reconciliation-service
COPY --from=services-build /workspace/dist/apps/reconciliation-service ./dist/apps/reconciliation-service
COPY apps/reconciliation-service/migrations apps/reconciliation-service/migrations
CMD ["node", "dist/apps/reconciliation-service/src/main.js"]

FROM tooling AS web
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN pnpm --filter @ibanking/web build
WORKDIR /workspace/apps/web
RUN mkdir -p node_modules/.vite-temp && chown node:node node_modules/.vite-temp
USER node

FROM tooling AS university-web
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/university-web apps/university-web
RUN pnpm --filter @ibanking/university-web build
WORKDIR /workspace/apps/university-web
RUN mkdir -p node_modules/.vite-temp && chown node:node node_modules/.vite-temp
USER node
