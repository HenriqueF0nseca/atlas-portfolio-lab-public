# Ambiente de desenvolvimento

O ambiente gerido usa proxy TLS. O Dockerfile aceita build secret opcional `proxy_ca` com bundle de CAs. Não desativa TLS. Sem secret, usa trust store normal da imagem.

Exemplo de override local (não contém credenciais):

```yaml
services:
  api:
    build:
      secrets: [proxy_ca]
  web:
    build:
      secrets: [proxy_ca]
secrets:
  proxy_ca:
    file: /caminho/para/ca-bundle.pem
```

Execute `docker compose -f docker-compose.yml -f override-local.yml up --build -d`. O ambiente desta execução tem disco limitado: o frontend também pode correr com `cd apps/web && npm ci && npm run build && npm start`, mantendo DB/API em Docker.

Para chamadas externas em runtime atrás do proxy, monte também o bundle read-only no serviço API e defina `SSL_CERT_FILE` para esse caminho. O secret de build não é incluído na imagem final.
