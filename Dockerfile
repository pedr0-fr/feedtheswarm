FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/data/swarm.db
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
RUN mkdir /data && chown node /data
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "src/server.ts"]
