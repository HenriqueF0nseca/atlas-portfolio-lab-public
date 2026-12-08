# Alojamento gratuito do Atlas

O plano usa um único Web Service Free no Render, em Frankfurt, e um projeto PostgreSQL Free no Neon, na mesma região. O Render termina HTTPS e encaminha o tráfego para o gateway autenticado. Next.js e FastAPI ficam em loopback no mesmo contentor. A base de dados usa uma ligação TLS verificada e continua a ser a fonte de verdade.

- O Render disponibiliza 750 horas mensais por workspace. Após 15 minutos sem tráfego, o serviço adormece e pode demorar cerca de um minuto a reabrir. Sem método de pagamento, ultrapassar os limites de tráfego ou compilação implica suspensão ou bloqueio de novas compilações. [Render Free](https://render.com/docs/free)
- O Neon Free inclui 1 GB de PostgreSQL, 100 CU-horas por projeto e 5 GB de transferência pública por mês. O projeto suspende quando esgota a quota de computação ou transferência. A recuperação imediata gratuita cobre até seis horas, pelo que convém manter cópias próprias verificadas. [Neon Free](https://neon.com/docs/introduction/plans#free-plan)
- A atualização periódica de mercado fica desativada neste alojamento. Os pedidos continuam a atualizar a cache nos intervalos normais e a identificar dados desatualizados. A cobertura depende das credenciais e dos limites dos fornecedores.

## Publicar

1. Criar um projeto Neon Free com PostgreSQL 16, na região de Frankfurt, e uma base inicial de teste separada. Usar a ligação direta do Neon. Em `DATABASE_URL` usar o prefixo `postgresql+psycopg://`, `sslmode=verify-full`, `channel_binding=require` e `connect_timeout=10`. No contentor Debian do Render, usar `sslrootcert=/etc/ssl/certs/ca-certificates.crt`. O atalho `sslrootcert=system` falhou com a versão de libpq deste contentor. Guardar a ligação só como segredo de runtime e deixar o hostname do Neon resolver por DNS. [TLS no Neon](https://neon.com/blog/avoid-mitm-attacks-with-psql-postgres-16)
2. Ligar o Render apenas ao repositório privado do Atlas. Usar [render.yaml](../render.yaml) como Blueprint na branch que passou no CI. Confirmar que o único recurso a criar é um Web Service Free. A configuração define o utilizador `atlas` e gera a palavra-passe do preview no Render. A base Neon de teste começa vazia e o serviço cria apenas a seed fictícia AMD na inicialização.
3. Confirmar `/_preview/health` com HTTP 200, `/portfolio` e o ledger com HTTP 401 sem sessão, e depois testar navegação autenticada e a seed. Medir o primeiro arranque após suspensão antes de usar o novo endereço como principal. Configurar as chaves de mercado no painel de ambiente se estiverem disponíveis para este destino.

Em 21 de novembro de 2026, o [serviço Atlas no Render](https://atlas-portfolio-lab.onrender.com/portfolio) foi publicado com a revisão `aca9949`. A prontidão devolveu HTTP 200 e as rotas da carteira e do ledger devolveram HTTP 401 sem credenciais. O primeiro arranque criou a revisão `0032` e a fixture fictícia AMD. A verificação autenticada do contentor executou com a fixture do [CI](https://github.com/HenriqueF0nseca/atlas-portfolio-lab/actions/runs/44857959672).

## Transferir o estado do preview atual

Fazer o ensaio apenas com a fixture. Para a mudança final, confirmar o estado da base atual e interromper temporariamente as escritas. Usar um acesso privado autorizado ao PostgreSQL do Railway. Conservar o Railway enquanto o restauro e os testes estiverem por validar.

1. Verificar o tamanho da base com `pg_database_size(current_database())` e comparar com a quota do Neon. Preparar no Neon uma base vazia com um nome terminado em `_restore`. Exportar localmente a ligação de origem em `DATABASE_URL` e a ligação direta de destino em `ATLAS_RESTORE_DATABASE_URL`, mantendo ambas fora do histórico de comandos e do Git.
2. Correr `python scripts/backup_restore_check.py /caminho/privado/atlas.dump` com `pg_dump` e `pg_restore` de versão compatível. O script faz a cópia consistente, restaura numa base vazia e compara contagens e conteúdo das tabelas públicas e dos espaços privados dos convidados. Guardar o ficheiro num local privado e cifrado. [Migração PostgreSQL com Neon](https://neon.com/migration)
3. Apontar o serviço Render para a base restaurada apenas depois da validação. Revalidar a conta agregada, contas individuais, transações, caixa, dividendos e exportações. Quando começar a escrever no Neon, voltar à instância antiga exigirá reconciliar as operações entretanto registadas.

### Mudança concluída em 21 de novembro de 2026

O Railway usava PostgreSQL 18 e a revisão `0031`. Foi transferido um snapshot lógico consistente para o esquema `0032` do PostgreSQL 16 no Neon. A importação confirmou igualdade das linhas das 21 tabelas persistentes numa única transação antes de gravar. As três contas e sete transações do Atlas foram verificadas de novo no Neon. O estado da origem manteve o mesmo hash depois de parar o frontend. A cache reconstruível de mercado e a recolha de cotações ficaram de fora do snapshot lógico.

O Neon tem um snapshot manual após a importação. Foi restaurado numa branch isolada, onde o hash do conteúdo das 21 tabelas coincidiu com a cópia original. As execuções web, API e PostgreSQL do preview no Railway foram paradas, com o volume antigo preservado. A chave de cotações foi configurada como variável de runtime no Render. A verificação opcional `ATLAS_VERIFY_STARTUP=1` usa as credenciais do gateway apenas em loopback e regista contagens e estado do fornecedor, sem incluir operações, preços ou credenciais.

A [verificação autenticada no Render](https://dashboard.render.com/web/srv-dc0ghg142hec73bbk54g/deploys/dep-dc0h9hmk1f9s7395ea8g) confirmou as três contas, as sete transações e um fecho de AMD em 2 de janeiro de 2026 devolvido pela EODHD. O autoteste foi desativado na configuração após a verificação para evitar gastar quota em arranques normais.

O Railway documenta um plano de 0 USD com 1 USD mensal de utilização após o trial. Esse limite pode interromper o serviço até ao ciclo seguinte. Um restauro verificado permite mudar de fornecedor antes de esgotar o crédito. [Railway Free](https://docs.railway.com/pricing/free-plan)

## Cópias diárias cifradas

O Neon Free tem restauro imediato de até seis horas e um snapshot manual. A agenda nativa exige um plano pago. O workflow `Atlas encrypted backup` está ativo no repositório privado e tem uma execução agendada diariamente para as 03:37 UTC. Em cada execução, restaura a cópia num PostgreSQL 16 descartável e compara contagens e hashes da origem e do destino. Depois cifra o ficheiro com uma chave pública age e guarda-o como artefacto durante sete dias. Cada cópia cifrada tem um limite de 25 MiB. Se exceder o limite ou o restauro falhar, a execução falha. [Planos Neon](https://neon.com/docs/introduction/plans#snapshots) · [Agenda do GitHub Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

Em 3 de dezembro de 2026, a primeira execução manual de produção validou a ligação de leitura e o restauro isolado. O GitHub publicou um artefacto cifrado de 555 172 bytes com validade até 10 de dezembro. O limite de despesa do Actions estava definido em zero, com bloqueio do consumo pago. A chave privada foi mantida localmente com acesso restrito à conta Windows. [Execução verificada](https://github.com/HenriqueF0nseca/atlas-portfolio-lab/actions/runs/47219530527)

Em 4 de dezembro de 2026, a primeira execução por agenda também validou o restauro isolado e publicou um artefacto cifrado com retenção de sete dias. O disparo foi registado depois da hora prevista. [Execução agendada verificada](https://github.com/HenriqueF0nseca/atlas-portfolio-lab/actions/runs/47347390197)

Antes de ativar a agenda na branch principal do repositório privado, configurar um utilizador PostgreSQL dedicado e de leitura, com acesso às tabelas comuns e aos espaços privados que a aplicação cria. Confirmar que esse utilizador consegue exportar e validar todos os esquemas atuais e futuros. Em **Settings → Secrets and variables → Actions**, guardar a ligação direta desse utilizador como segredo `ATLAS_BACKUP_DATABASE_URL`, com `sslmode=verify-full`, `channel_binding=require`, `connect_timeout=10` e `sslrootcert=/etc/ssl/certs/ca-certificates.crt`. Usar a variável `ATLAS_BACKUP_AGE_RECIPIENT` para a chave pública age. Guardar a chave privada fora do GitHub, num local seguro. Definir `ATLAS_PRODUCTION_BACKUPS=1` só depois de aprovar este destino e estes acessos.

Para verificar a primeira cópia, executar o workflow manualmente na branch principal com a opção de produção e confirmar o artefacto. Descarregar e decifrar com `age --decrypt -i /caminho/privado/chave.age -o atlas.dump atlas.dump.age`. Restaurar com `pg_restore --no-owner --no-acl --exit-on-error -d atlas_backup_restore atlas.dump` numa base isolada e vazia. O artefacto semanal deixa de estar disponível no fim da sua retenção. Guardar uma cópia cifrada num destino privado para retenção mais longa.

## Acesso com Google

Cria um cliente OAuth do tipo **Aplicação Web** no Google Auth Platform. Para o serviço público principal, regista `https://atlaslab-b84n.onrender.com/entrar/google/retorno` como URI de redirecionamento autorizado. O ecrã público de entrada está em `/entrar` e a página de privacidade em `/privacidade`. O fluxo pede os âmbitos `openid` e `email` e guarda apenas o identificador Google da conta.

Guarda `ATLAS_GOOGLE_CLIENT_ID`, `ATLAS_GOOGLE_CLIENT_SECRET` e `ATLAS_GOOGLE_ORIGIN=https://atlaslab-b84n.onrender.com` nas variáveis do serviço Render. Mantém o segredo fora do Git. Cada segundo endereço onde quiseres ativar o botão precisa do próprio valor de origem e da respetiva URI autorizada no Google. Sem a configuração o Atlas apresenta o acesso habitual.

No navegador, as pessoas que já têm conta entram primeiro no Atlas e escolhem **Definições → Gerir o meu acesso → Associar conta Google**. A primeira entrada com Google cria uma carteira privada nova quando o registo público está ativo. A aplicação Android 1.1 abre páginas numa WebView. O Google requer um navegador compatível para este método de autenticação.

## Página de arranque do Atlas

O [link de entrada](https://abrir-atlas.arcanewalnut32.chatgpt.site) está alojado separadamente e abre enquanto o Render arranca. O código está em `apps/launcher/worker.mjs`, com testes em `apps/launcher/worker.test.mjs`.

A página verifica apenas o estado público de `/_preview/health` no Render e abre a Carteira no endereço habitual assim que recebe uma resposta de prontidão. O login e os dados da carteira continuam a ser tratados no Atlas. O atalho web instalado e o APK Android continuam a abrir o respetivo endereço original.

