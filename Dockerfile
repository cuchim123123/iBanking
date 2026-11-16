ARG NODE_IMAGE
FROM ${NODE_IMAGE} AS tooling
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/runtime/package.json packages/runtime/package.json
COPY apps/banking/package.json apps/banking/package.json
COPY apps/tuition/package.json apps/tuition/package.json
COPY apps/student-management/package.json apps/student-management/package.json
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
RUN pnpm prisma:generate
RUN pnpm build:services
RUN echo '{"name":"@ibanking/runtime","main":"./index.js"}' > dist/packages/runtime/package.json && \
    echo '{"name":"@ibanking/contracts","main":"./index.js"}' > dist/packages/contracts/package.json

FROM tooling AS production-dependencies
RUN CI=true pnpm install --prod --frozen-lockfile --filter ibanking

FROM ${NODE_IMAGE} AS service-runtime
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=production-dependencies /workspace/node_modules ./node_modules
COPY --from=services-build /workspace/node_modules/@prisma/client-banking ./node_modules/@prisma/client-banking
COPY --from=services-build /workspace/node_modules/@prisma/client-tuition ./node_modules/@prisma/client-tuition
COPY --from=services-build /workspace/node_modules/@prisma/client-student ./node_modules/@prisma/client-student
COPY --from=services-build /workspace/dist/packages ./dist/packages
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
