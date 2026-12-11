FROM node:26-alpine AS builder
WORKDIR /code/
ADD frontend/package-lock.json .
ADD frontend/package.json .
RUN npm ci
ADD frontend .
RUN npm run build

FROM node:26-alpine
RUN apk upgrade --no-cache
WORKDIR /code/
ADD package.json .
ADD package-lock.json .
RUN npm ci --omit=dev && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm

ADD . .
COPY --from=builder /code/dist/ frontend/dist/ 

CMD ["node", "src/index.js" ]
ENTRYPOINT []