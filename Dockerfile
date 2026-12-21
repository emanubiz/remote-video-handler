# Multi-stage build for Remote Video Handler.
# See docs/DEPLOYMENT.md for volumes (videos, certificates) and ports.

# Stage 1: install every dependency (root package.json holds them all,
# the two React apps resolve their modules from the root node_modules).
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# Stage 2: build the client PWA.
# `npm run client:build` builds client-webapp/ and copies the output to
# server/static/client-webapp/, which is where Express serves it from.
FROM node:24-alpine AS client-builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY client-webapp/ ./client-webapp/
RUN npm run client:build

# Stage 3: build the admin dashboard (output in server/static/admin-frontend/).
FROM node:24-alpine AS admin-builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY admin-frontend/ ./admin-frontend/
RUN npm run admin:build

# Stage 4: runtime image.
FROM node:24-alpine
WORKDIR /usr/src/app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Server code (videos and certificates are excluded by .dockerignore)
COPY server/ ./server/
COPY start.sh ./

# Frontend builds, at the paths the server serves them from
COPY --from=client-builder /app/server/static/client-webapp ./server/static/client-webapp
COPY --from=admin-builder /app/server/static/admin-frontend ./server/static/admin-frontend

# Mount points: videos (-v ./videos:/usr/src/app/server/static/videos),
# certificates (-v ./cert:/usr/src/app/cert) and saved screen assignments
# (-v ./data:/usr/src/app/data)
RUN mkdir -p server/static/videos cert data && chmod +x start.sh

# 3000/tcp: HTTPS (web apps, REST, Socket.IO) - 9000/udp: OSC bridge
EXPOSE 3000 9000/udp

CMD ["./start.sh"]
