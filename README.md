# Atlas Portfolio Lab

Base nova, independente, Next.js 15 / React / TypeScript + FastAPI + PostgreSQL 16. Sem HTML V2, importação de localStorage ou dados pessoais. Interface em português de Portugal.

## Continuar localmente

Depois de clonar, siga [o guia de desenvolvimento local](docs/local-development.md), com instruções para Docker, Windows/PowerShell e frontend com atualização automática. As credenciais do Railway e as bases de dados não são transferidas para o GitHub.

Para alojamento sem subscrição, consulte o [guia de publicação e migração para Render e Neon](docs/hosting-free.md).

## Executar

```sh
cp .env.example .env
# Opcional: definir EODHD_API_KEY apenas no .env
# Sem chave, ledger funciona; pesquisa/cotações apresentam erro explícito.
docker compose up --build -d
```

Web: http://localhost:3000 · API/OpenAPI: http://localhost:8000/docs

Só expõe portas em loopback. Sem autenticação: destinado a uso local. PostgreSQL persiste no volume `atlas_db`; migrations Alembic executadas antes do seed idempotente. A única transação inicial é uma compra **fictícia** de 1 AMD em 2026-01-02 por 223,47 USD, sem comissões. Não representa fecho oficial. O formulário permite operações adicionais apenas por submissão explícita.

## Testes

```sh
docker compose exec api pytest -q
cd apps/web
npm ci --cache /tmp/atlas-npm-cache
npm test
npx playwright install --with-deps chromium
npm run test:e2e
```

Os testes de integração assumem base limpa de demonstração, sem chave e sem operações manuais. Para os isolar da sua carteira, use outro projeto Compose: `docker compose -p atlas-test up --build -d` com portas livres, teste e remova **apenas esse** projeto. Não apague o volume da sua carteira.

## Funcionalidades

- Pesquisa externa por nome/ticker/ISIN via EODHD, debounce, cache PostgreSQL, listing e moeda explícitos.
- Detalhe de instrumento, ECharts de fechos raw, tabela raw/adjusted, fonte/data/cache visíveis.
- Ledger BUY/SELL com Decimal/NUMERIC, validação de vendas e operações retroativas, watchlist persistente.
- Avaliação por data de negociação; nunca começa antes da primeira compra. Conversão USD→EUR por EURUSD.FOREX datado (divisão pela taxa USD/EUR).
- Carteira, Mercados, Pesquisa, Ativo, Transações, Movimentos de caixa, Watchlist, Análise, Desempenho, Dividendos e Definições, com navegação responsiva e estados de erro.
- Movimentos de caixa inclui depósitos, levantamentos e transferências manuais, além de compras, vendas, comissões e dividendos recebidos. As transferências na mesma moeda têm um único registo e efeito líquido zero em Aggregated.
- A ficha de cada ativo mostra histórico diário de até dez anos, conforme a cobertura, e diferencia barras intradiárias e cotações recolhidas. Em Dividendos, a associação usa data de pagamento e moeda quando há um único evento elegível. Pagamentos ambíguos ficam visíveis separadamente.
- As posições abertas consultam a cotação de cada ativo na moeda do listing. Com a página visível, a consulta repete-se a cada minuto em sessão e a cada cinco minutos fora de sessão, segundo o intervalo indicado pela API. A hora da observação, a fonte e eventuais falhas ficam visíveis junto da avaliação de fecho.
- Em Atribuição, os ETFs usam os pesos publicados pelo fornecedor. A interface indica a data do perfil e mantém a parte restante sem classificação.

## Limitações e estado honesto

Não foi fornecida a pasta `docs/` original, contratos ou roadmap completo: a implementação segue a milestone 1 descrita nos três anexos. Os novos documentos em `docs/` descrevem esta implementação, não substituem silenciosamente o handoff ausente.

Pesquisa e cotações live foram verificadas em 2026-11-17 após configuração da chave no servidor: pesquisa Microsoft, histórico AMD.US e FX EURUSD.FOREX. Cobertura de outros instrumentos depende do plano do fornecedor. Testes de adapter usam mocks isolados dos dados da aplicação. Quando falta cobertura, o gráfico indica o erro ou a série disponível. A avaliação intradiária usa observações do fornecedor e assinala cache desatualizada e minutos excluídos. A consulta regular do gráfico da carteira ocorre de cinco em cinco minutos enquanto o separador está visível.

O forward-fill de fechos está limitado a quatro dias corridos e indica a data de origem. Um split confirmado altera as quantidades e preserva o custo total. A avaliação recusa transportar o fecho anterior através do split. Em dias com operações sem hora fica omitida a avaliação intradiária. Para operações todas datadas no mesmo dia e listing, a posição segue a hora de execução. A conversão usa FX datado para USD/EUR. Com cotações recolhidas, a avaliação intradiária aceita observações anteriores até dois minutos do mesmo dia UTC. Com barras de um minuto, usa apenas o mesmo minuto para cada posição e para o câmbio. O líquido de caixa é o movimento do período, sem inferir saldo bancário ou tratamento fiscal. A rentabilidade estimada continua a usar o ledger de títulos.

A cache de mercado é guardada em PostgreSQL. A janela de atualização é de cinco minutos para a pesquisa, uma hora para os fechos e um dia para históricos de splits e fundamentais. As cotações usam o intervalo de atualização da sessão. Depois da janela, o Atlas tenta atualizar a resposta e sinaliza se teve de recorrer à observação anterior. As entradas podem ser conservadas após esta janela para esse recurso. Definições mostra o número de entradas por categoria. A limpeza explícita de uma categoria afeta apenas a cache de respostas desse tipo. As composições históricas arquivadas, as datas de cobertura observada e o ledger têm tabelas próprias.

Dados de instrumentos com moeda não suportada pelo plano ou preços sem cobertura podem falhar. A pesquisa não usa fallback local. Cache desatualizada mantém aviso e timestamp, nunca substitui o preço pela compra fictícia. Cache de pesquisa: 5 minutos; EOD: 1 hora. Rate limit local de 120 pedidos/minuto/IP; não adequado a múltiplos workers/proxy público.

Licenciamento EODHD depende de plano e finalidade: documentação consultada indica free plan pessoal com 20 pedidos/dia e histórico de um ano; não constitui autorização de redistribuição pública. Confirmar termos comerciais antes de publicar. Ver `docs/market-data.md`.

## Próximas três tarefas

1. Qualificar o atraso intradiário e a cobertura de ETFs para cada bolsa incluída no plano contratado.
2. Integrar calendários de bolsa para distinguir feriados de intervalos sem observação.
3. Cobrir frações liquidadas em dinheiro, mudanças de ticker e composição histórica de ETFs quando houver uma fonte licenciada.

### Alternativa verificada neste ambiente

```sh
docker compose up --build db api -d
cd apps/web
npm ci
npm run build
npm start
```

DB/API foram executados em Docker e o frontend em modo de produção no host. O build completo da imagem web não terminou neste ambiente de 8 GB de disco (ENOSPC); não é apresentado como validado. Proxy TLS empresarial pode exigir o override descrito em `docs/development.md`.

Smoke test opcional (consome quota): com dependências API instaladas e chave exportada apenas no terminal, `PYTHONPATH=apps/api python scripts/smoke_market.py`. A validação live posterior foi realizada através da API alojada; ver `docs/verification.md`.

### Evidências desta entrega

13 testes Pytest, 1 Vitest e 6 Playwright passaram. Build Next/TypeScript passou. Relatórios e estado final do ledger estão em `evidence/` no ZIP de entrega. `history.bundle` contém os commits isolados desta implementação; pode consultar/restaurar com `git clone history.bundle atlas-source`.

## Preview alojado

Foi publicada uma versão de teste protegida em https://atlas-web-preview.up.railway.app/portfolio, com Next.js, FastAPI e PostgreSQL persistente no Railway. As credenciais de preview são entregues separadamente e nunca são incluídas no código. Sem chave EODHD, os dados de mercado permanecem explicitamente indisponíveis. Configuração, limitações do arranque e verificações externas estão em `docs/hosting.md`.
