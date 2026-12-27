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
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1))"
