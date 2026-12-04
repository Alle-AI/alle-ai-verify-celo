# Alle-AI Verify service. Secrets (AGENT_PRIVATE_KEY, ALLE_AI_API_KEY) are supplied as
# environment variables at run time and are never baked into the image.
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY contracts ./contracts
COPY scripts/compile.mjs ./scripts/compile.mjs
RUN npm run compile && npm prune --omit=dev
COPY src ./src
COPY public ./public
ENV NODE_ENV=production PORT=3001
EXPOSE 3001
USER node
CMD ["node", "src/server.mjs"]
