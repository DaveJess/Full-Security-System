FROM node:22-slim
RUN apt-get update && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
RUN npx prisma generate && npm run build
EXPOSE 4000
# Early development: sync schema with `db push` (creates public + security schemas).
# Switch to `prisma migrate deploy` once migrations are generated; seed is added in step 6.
CMD ["sh", "-c", "npx prisma db push --accept-data-loss && npx tsx prisma/seed.ts && node dist/src/server.js"]
