FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
ENV DATA_FILE=/data/data.json
EXPOSE 8080
CMD ["node","server.js"]
