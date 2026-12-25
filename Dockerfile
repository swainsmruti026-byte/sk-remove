# SK Remove - production image
# Node 20+ server with ffmpeg and ffprobe installed, because the video pipeline
# (probe, frame extraction, re-encode with the original audio) shells out to them.

FROM node:22-bookworm-slim

# ffmpeg brings ffprobe with it on Debian.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first so the layer is cached across code changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

ENV NODE_ENV=production \
    PORT=3000 \
    STORAGE_DIR=/tmp/sk-remove-storage

# The container filesystem is not writable for the node user outside /tmp,
# so uploads, results and history live there. On a free host that directory
# is ephemeral: history is lost on restart or redeploy.
RUN mkdir -p /tmp/sk-remove-storage && chown -R node:node /tmp/sk-remove-storage

USER node

EXPOSE 3000

# Same start behaviour as `npm start`.
CMD ["npm", "start"]
