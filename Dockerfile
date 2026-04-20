# StreamLab Translator ??? Dockerfile
# Required because Railway's default Node buildpack doesn't include ffmpeg.
FROM node:20-slim

# Install ffmpeg + certs
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Deps first for better caching
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

# App code
COPY src ./src
COPY docs ./docs

# Railway injects PORT env var ??? we respect it in server.js
ENV NODE_ENV=production

EXPOSE 3000

CMD ["node", "src/server.js"]
