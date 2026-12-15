FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

# ffmpeg decodes each track once to draw its real waveform (src/audioPeaks.js).
RUN apk add --no-cache ffmpeg

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

COPY src ./src

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://localhost:8080/healthz || exit 1

USER node
CMD ["node", "src/index.js"]
