FROM node:22-alpine

# Baileys 6.7.24 declares libsignal as a git+https dependency.
# Install Git before npm install so npm can clone that dependency on clean builders.
RUN apk add --no-cache git ca-certificates \
    && git --version

ENV NODE_ENV=production PORT=3000 APP_DATA_DIR=/app/.data GIT_TERMINAL_PROMPT=0
WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund --foreground-scripts

COPY . .
RUN mkdir -p /app/.data && chown -R node:node /app
USER node

EXPOSE 3000
CMD ["node", "server.js"]
