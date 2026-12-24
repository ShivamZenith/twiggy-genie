FROM node:22-bookworm-slim
WORKDIR /app
COPY . .
ENV NODE_ENV=production
EXPOSE 8787
CMD ["node", "src/server.js"]
