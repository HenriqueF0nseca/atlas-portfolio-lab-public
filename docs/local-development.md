# Continuar o desenvolvimento localmente

## Requisitos

- Git e Docker Desktop/Engine com Docker Compose v2.
- Para desenvolver o frontend fora do Docker: Node.js 22 ou 24 e npm.
- Para desenvolver a API fora do Docker: Python 3.12 e um PostgreSQL separado.

## Primeiro arranque após clonar

Na raiz do repositório:

```sh
cp .env.example .env
docker compose up --build -d
```

No PowerShell, use `Copy-Item .env.example .env` para a cópia.

Web: http://localhost:3000/portfolio
API e contrato OpenAPI: http://localhost:8000/docs

Para dados de mercado, preencha **apenas no seu `.env` local** a variável `EODHD_API_KEY`. Use uma chave própria do fornecedor. Sem chave, o ledger funciona e o fornecedor apresenta erro explícito.

O PostgreSQL do computador começa com exatamente uma compra fictícia AMD de 2026-01-02, quantidade 1, preço 223,47 USD. Não se transfere a base de dados ou operações feitas no preview. O volume local `atlas_db` mantém as operações locais entre reinícios.

O Compose configura `API_URL=http://api:8000` também durante o build Next.js: as rewrites são fixadas no build. Para builds Docker fora do Compose, passe `--build-arg API_URL=http://<backend>:8000`.

## Frontend com atualização automática

```sh
docker compose up --build db api -d
cd apps/web
npm ci
npm run dev
```

Abrir http://localhost:3000. O frontend no host usa por omissão o backend em http://localhost:8000.

## Verificar e diagnosticar

```sh
docker compose ps
docker compose logs --tail=100 api web
cd apps/web
npm test
node --test preview-server.test.mjs
```

Os testes Pytest de integração e os E2E offline exigem uma base de teste isolada, sem chave de mercado e sem operações manuais. Não execute esses testes sobre a carteira que está a utilizar. Consulte os comandos de desenvolvimento acima.

## Atualizar e parar

Na raiz:

```sh
git pull
docker compose up --build -d
docker compose down
```

`down` sem `-v` preserva a base. Não remover o volume se quiser manter as operações locais.

## Onde trabalhar

- `apps/web/app` e `apps/web/components`: rotas e UI Next.js/React/TypeScript.
- `apps/api/atlas`: API, providers, ledger e avaliação.
- `apps/api/migrations`: evolução do esquema PostgreSQL via Alembic.
- `apps/api/tests`, `apps/web/e2e`: testes.

A autenticação por palavra-passe existe apenas no preview alojado. O Compose local expõe portas só em loopback. `.env`, chaves, passwords, caches, bases de dados e ficheiros da sessão não pertencem ao repositório.
