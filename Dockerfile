FROM node:20-alpine

# Baileys pulls libsignal from a Git URL; npm needs Git available during install.
RUN apk add --no-cache git openssh-client ca-certificates python3 make g++ \
    && git --version

ENV NODE_ENV=production PORT=3000 APP_DATA_DIR=/app/.data
WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund --foreground-scripts

COPY . .
RUN mkdir -p /app/.data && chown -R node:node /app
USER node
EXPOSE 3000
CMD ["node", "server.js"]
