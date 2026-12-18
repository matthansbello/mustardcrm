# Mustard Workspace collab server (Hocuspocus) for Cloud Run.
# Build from the repository root so the shared workspace code is in the context:
#   gcloud builds submit --tag REGION-docker.pkg.dev/PROJECT/ws/collab -f collab/Dockerfile .
FROM node:24-slim AS build
WORKDIR /app
COPY collab/package.json collab/package-lock.json* ./collab/
RUN cd collab && npm ci --no-audit --no-fund
COPY collab ./collab
COPY lib/workspace/shared ./lib/workspace/shared
COPY lib/workspace/core ./lib/workspace/core
RUN cd collab && npm run build && npm prune --omit=dev

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=build /app/collab/node_modules ./node_modules
COPY --from=build /app/collab/dist ./dist
COPY --from=build /app/collab/package.json ./package.json
EXPOSE 8080
CMD ["node", "dist/index.js"]
