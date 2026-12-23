FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && mkdir /data && chown node:node /data
COPY *.js ./
COPY public ./public
USER node
ENV DB_PATH=/data/tomato.sqlite HOST=0.0.0.0 PORT=3100
VOLUME /data
EXPOSE 3100
CMD ["node","server.js"]
