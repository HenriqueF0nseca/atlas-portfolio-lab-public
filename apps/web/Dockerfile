FROM node:22-alpine
WORKDIR /app
COPY . .
ARG API_URL=http://127.0.0.1:8000
ENV API_URL=${API_URL}
RUN --mount=type=secret,id=proxy_ca,target=/run/secrets/proxy_ca \
    if [ -f /run/secrets/proxy_ca ]; then NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca npm ci; else npm ci; fi && \
    npm cache clean --force && npm run build
CMD ["npm","start"]
