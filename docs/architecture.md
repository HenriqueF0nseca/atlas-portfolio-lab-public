# Arquitetura da milestone 1

Monorepo modular: `apps/api/atlas/db.py` persistência SQLAlchemy; migrations Alembic versionadas; `provider.py` contrato MarketDataProvider, adapter EODHD e cache; `engine.py` cálculo puro Decimal; `main.py` API validada. `apps/web` App Router Next.js, componentes de pesquisa/ledger/ativos e gráfico ECharts.

PostgreSQL é a fonte de verdade para instrumentos, operações, watchlist e cache. Valores monetários NUMERIC(24,8); JSON de resposta transporta Decimal como string. Escritas do ledger bloqueiam a operação inicial da carteira para serializar validações. Moeda de transação coincide com listing. Nenhum módulo de migração de protótipos.

O frontend só chama API same-origin via rewrite Next; chave nunca chega ao browser. API OpenAPI disponível em /docs. Compose faz migrations e seed antes de arrancar. Sem autenticação deliberadamente restrito a localhost.
# Contas e vista agregada

As contas persistem em `portfolios`, com identificador e nome livres. O nome de uma conta não determina a moeda dos seus instrumentos nem a moeda de apresentação.

`aggregated` é uma vista calculada que reúne as transações de todas as contas. Cada conta mantém o custo das suas posições, incluindo vendas. As novas transações exigem uma conta concreta. A conta legada `demo` é apresentada como Demonstração e preserva a compra fictícia inicial.

A anulação individual usa `PUT /api/v1/portfolios/{pid}/transactions/{trade_id}/void` com a versão atual e um motivo. A API bloqueia a conta durante a gravação, valida o histórico do ativo e regista a alteração no histórico de revisões. Repetir o pedido com a mesma versão e motivo devolve a anulação registada. As transações anuladas ficam excluídas das posições, do histórico de carteira, da listagem de transações e das exportações correntes. A revisão e o recibo original continuam consultáveis pelos seus percursos próprios. A migração 0028 impede a descida de versão se existirem operações anuladas que voltariam a contar.

A reversão de um lote começa com `GET /api/v1/portfolios/{pid}/imports/{request_id}/reversal-preview` e é confirmada com `PUT /api/v1/portfolios/{pid}/imports/{request_id}/reversal` e um motivo. A API repete as verificações sob o bloqueio da conta e grava o estado do lote, as anulações de todas as linhas e as revisões na mesma transação PostgreSQL. Uma venda que perderia cobertura, uma linha corrigida ou um dividendo reconciliado bloqueia o lote inteiro. O histórico apresenta a data e o motivo da reversão. A resposta de execução identifica cada linha e os pedidos repetidos com o mesmo motivo devolvem o mesmo resultado. O recibo inicial continua reservado à importação original e não volta a inserir as linhas. A migração 0029 protege a descida de versão da base depois da primeira reversão.

As configurações de CSV guardam a assinatura do cabeçalho e do separador, os índices das colunas e a convenção decimal. Os ficheiros e os dados das operações ficam fora da configuração guardada. As importações podem incluir `import_source` e `external_reference` por transação ou pagamento. A mesma referência ativa na mesma conta e origem bloqueia a linha. Coincidências de valores sem uma referência comum aparecem como avisos na pré-visualização e ficam disponíveis para confirmação.

Em **Transações → Importar transações e dividendos**, o seletor lê CSV UTF-8 ou Excel `.xlsx` da xStation com a folha **Operações em numerário**. O navegador lê o ficheiro e envia apenas os campos necessários à validação do lote. O preço da compra ou venda usa a moeda da listagem. Os dividendos e as comissões usam a moeda indicada para o movimento ou a moeda da conta XTB. Se faltar, o formulário pede confirmação. A retenção na fonte precisa de corresponder a um dividendo na mesma moeda, através da referência ou de um pagamento único do mesmo ativo na mesma data. Uma comissão entra se consta da própria linha ou se tem ligação inequívoca à transação. As referências da XTB permitem detetar duplicados na mesma carteira. **Importar apenas dividendos** permite usar um relatório cujas transações já foram importadas. As operações existentes podem ser corrigidas no histórico. [Exportação do histórico na xStation](https://www.xtb.com/pt/centro-de-ajuda/nossas-plataformas-6/historico-de-transacoes-e-operacoes-em-dinheiro-web-e-aplicacao-movel)

Em **Movimentos de caixa → Importar extrato de caixa**, o mesmo Excel importa depósitos e levantamentos. O navegador usa a moeda de cada movimento ou a da conta XTB e conserva a referência de origem. O servidor usa a mesma pré-visualização e deduplicação do CSV, com até 500 movimentos. Saldos do extrato, transferências entre carteiras, conversões e outros tipos continuam nos respetivos fluxos. [Histórico de depósitos e levantamentos da XTB](https://www.xtb.com/pt/centro-de-ajuda/taxas-e-pagamentos-7/onde-posso-ver-o-meu-historico-de-depositos-e-levantamentos)

Na **Watchlist**, a monitorização opcional verifica os limites de preço da conta por grupos de até quatro listagens de dois em dois minutos. A verificação usa a mesma cotação e a mesma política de sessão do painel de cada ativo. Um limite já atingido aparece na primeira observação utilizável. As observações seguintes só acrescentam outro aviso depois de a cotação sair do limite e voltar a atingi-lo. O histórico desta monitorização fica na página até reiniciar e a verificação termina ao sair da Watchlist.

# Isolamento por titular

O preview usa um titular autenticado no gateway. Uma conta Atlas organiza lançamentos desse titular. O modo isolado seleciona um par de origens Web/API para cada titular autenticado. Cada par usa uma base PostgreSQL própria e um papel PostgreSQL exclusivo sem acesso às bases dos outros titulares.

| Operação | Regra no modo isolado |
|---|---|
| Carteira, dividendos, caixa, preferências e exportações | A API consulta a base do titular, incluindo a vista agregada. |
| Registo, correção, associação e reversão | Recursos de outra base devolvem 404. Para transferências ou conversões, as duas contas têm de existir na mesma base. |
| Instrumentos e cotações | A API do titular mantém a sua cache e watchlist. |
| Administração de cache e diagnóstico | A API com `ATLAS_OWNER_WORKSPACE=1` recusa as rotas de administração e diagnóstico de fornecedores. |

Num ensaio dedicado, `ATLAS_OWNER_WORKSPACES` configura o gateway como um array JSON de objetos com `username`, `password`, `expiresAt`, `nextOrigin` e `apiOrigin`. O gateway valida a credencial e a expiração em cada pedido, aceita apenas origens configuradas no servidor e remove a credencial antes de encaminhar. Para revogar uma credencial, retira a entrada e reinicia o gateway. Por omissão, este modo escuta em loopback.

Uma instalação deste modo requer TLS no gateway, origens Web/API privadas e exclusivas por titular e a rewrite do Next a apontar para a API do respetivo titular. Cada API deve usar `ATLAS_OWNER_WORKSPACE=1` e credenciais PostgreSQL próprias. Revoga o privilégio `CONNECT` de `PUBLIC` nas bases dos titulares e concede-o apenas aos papéis previstos. O teste `test_owner_isolation.py` cria duas bases e dois papéis descartáveis num PostgreSQL local autorizado, executa leituras, escritas, transferências e exportações nos dois sentidos e verifica os dados e permissões diretamente no PostgreSQL. O CI repete o ensaio. A validação decorre antes da ativação desta topologia no Railway.

## Registo e convites no serviço Render

O contentor Render usa a mesma aplicação para o proprietário e para os restantes utilizadores. Quem abre o endereço sem sessão vê `/entrar` e pode escolher **Criar conta**. O registo em `/registar` começa com uma carteira vazia, num esquema PostgreSQL próprio. Cada utilizador escolhe um nome e uma palavra-passe e pode voltar a entrar em `/entrar`. A sessão pode ser terminada em `/acesso`.

O proprietário continua a poder gerar convites em `/convites`. Cada link expira em sete dias e é consumido na primeira utilização bem-sucedida. A variável `ATLAS_PUBLIC_SIGNUP=0` permite suspender o registo aberto durante manutenção. As sessões e as contas existentes continuam a funcionar.

Em **Definições → Gerir o meu acesso**, cada utilizador pode gerar um código de recuperação com a palavra-passe atual. O código aparece uma vez, é guardado pelo utilizador e substitui o anterior. Depois de o usar, o Atlas termina todas as sessões da conta. O proprietário pode suspender ou reativar o acesso de uma conta sem apagar a carteira. A palavra-passe do proprietário é gerida no ambiente de alojamento.

O proprietário continua a usar o esquema original. Cada convidado recebe um esquema PostgreSQL novo, migrado na mesma transação que cria o utilizador. A carteira inicial fica vazia. A API resolve a sessão no servidor, aplica o esquema a todas as transações da sessão SQLAlchemy e mantém esse contexto durante as exportações. A credencial PostgreSQL do processo é partilhada, pelo que a separação entre convidados é aplicada pela aplicação e pelo `search_path` de cada transação. O teste do backend grava e exporta uma transação fictícia com o primeiro convidado e prova que o segundo lhe fica sem acesso. O ensaio Chromium cobre os dois convites no contentor protegido.

O arranque atualiza os esquemas convidados após migrar o esquema principal. O acesso por formulário requer HTTPS e pode ser desativado no contentor com `ATLAS_INVITES=0`. Guarda a base Neon completa nos backups para incluir os esquemas convidados e as sessões. O gateway isolado com uma base distinta por papel continua disponível como topologia separada.
