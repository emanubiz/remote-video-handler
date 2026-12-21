# Multi-stage build for Remote Video Handler.
# See docs/DEPLOYMENT.md for volumes (videos, certificates) and ports.

# Stage 1: build both React apps with Vite. They resolve their modules from the
# root node_modules; `npm run build:all` writes straight to
# server/static/{client-webapp,admin-frontend}/, where Express serves them from.
FROM node:24-alpine AS frontend-builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.shared.mjs ./
COPY client-webapp/ ./client-webapp/
COPY admin-frontend/ ./admin-frontend/
RUN npm run build:all

# Stage 2: runtime image, with the runtime dependencies only.
FROM node:24-alpine
WORKDIR /usr/src/app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Server code (videos and certificates are excluded by .dockerignore)
COPY server/ ./server/
COPY start.sh ./

# Frontend builds, at the paths the server serves them from
COPY --from=frontend-builder /app/server/static/client-webapp ./server/static/client-webapp
COPY --from=frontend-builder /app/server/static/admin-frontend ./server/static/admin-frontend

# Mount points: videos (-v ./videos:/usr/src/app/server/static/videos),
# certificates (-v ./cert:/usr/src/app/cert) and saved screen assignments
# (-v ./data:/usr/src/app/data)
RUN mkdir -p server/static/videos cert data && chmod +x start.sh

# 3000/tcp: HTTPS (web apps, REST, Socket.IO) - 9000/udp: OSC bridge
EXPOSE 3000 9000/udp

CMD ["./start.sh"]
