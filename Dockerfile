FROM node:22.23.4-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts
COPY tessdata ./tessdata

ENV NODE_ENV=production
EXPOSE 8010
CMD ["sh", "-c", "npm run db:migrate && npm start"]
