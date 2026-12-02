# Atlas Portfolio Lab

Aplicação em português para acompanhar carteiras de investimento. Inclui registo de transações, análise de posições e desempenho, controlo de caixa, património manual e dividendos.

[Usar o Atlas](https://atlas-portfolio-lab.onrender.com/portfolio) · [Desenvolvimento local](docs/local-development.md) · [Dados de mercado](docs/market-data.md)

Na aplicação alojada, escolhe **Criar conta** na página de entrada. Cada conta começa com uma carteira privada e vazia.

## Executar localmente

Com Docker Compose instalado:

```
cp .env.example .env
docker compose up --build -d
```

Abre a [carteira local](http://localhost:3000/portfolio). A instalação local começa com uma compra fictícia de uma ação AMD. As cotações e a pesquisa externa dependem da chave e da cobertura do fornecedor. Guarda as chaves no servidor ou no ficheiro local `.env`.

O frontend usa Next.js, React e TypeScript. A API usa FastAPI, PostgreSQL e migrações Alembic.
