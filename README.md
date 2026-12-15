# API Banco Inter - Pluggy + SQLite

## Módulo de estoque

O módulo `/estoque.html` reúne posição por produto e depósito, entradas, saídas, ajustes, transferências e histórico. Ele reutiliza o cadastro de produtos e o razão imutável de movimentações; recebimentos registrados em Ordens de Compra já aparecem como entradas no histórico. Recebimentos sem depósito ficam identificados como **Sem depósito**.

As permissões são atribuídas em Cadastro de usuários e preferências: `estoque.posicao.visualizar`, `estoque.movimentacao.registrar`, `estoque.movimentacao.consultar` e `cadastros.depositos.acessar`.

- `GET /api/estoque/posicao` - posição pesquisável por produto, depósito e status.
- `GET|POST /api/estoque/movimentacoes` - consulta o histórico ou registra entrada, saída e ajuste.
- `GET|POST /api/estoque/depositos` e `PUT /api/estoque/depositos/:id` - consulta e administra depósitos.
- `POST /api/estoque/transferencias` - transfere saldo entre depósitos ou do saldo sem depósito para um depósito.

## Cadastro de fornecedores

O modulo de fornecedores usa as tabelas SQLite `fornecedores` e `fornecedores_codigos`, criadas de forma aditiva durante `initDb()`. A tela mostra um codigo numerico sequencial iniciado em 1; o UUID permanente continua sendo usado internamente. CPF e CNPJ sao normalizados sem mascara e possuem unicidade no banco. O campo CNPJ aceita os formatos numerico e alfanumerico de 14 posicoes; os digitos verificadores seguem o algoritmo modulo 11 da Receita Federal. As rotas exigem sessao e permissao `flag_cadastros`.

- `GET /api/fornecedores?q=&tipo=F|J` - pesquisa por nome ou documento.
- `GET /api/fornecedores/:id` - consulta um fornecedor para edicao.
- `POST /api/fornecedores` - cria fornecedor pessoa fisica ou juridica.
- `PUT /api/fornecedores/:id` - atualiza o registro mantendo o ID.
- `POST /api/fornecedores/consulta-cnpj` - consulta dados publicos e preenche o formulario, sem salvar o fornecedor.

A Receita Federal disponibiliza consulta oficial de CNPJ por meio do SERPRO. O servico exige contratacao, certificado e-CNPJ e credenciais de acesso, que nao estao configuradas neste projeto. A consulta tenta primeiro a BrasilAPI (`https://brasilapi.com.br/api/cnpj/v1/{cnpj}`), com identificacao explicita do cliente HTTP; se a fonte responder com erro ou estiver indisponivel, usa o acesso publico do CNPJa (`https://api.cnpja.com/v2/establishments/{cnpj}`), sem chave. O acesso publico do CNPJa usa cache de ate 45 dias, pode consultar a Receita em tempo real para dados mais antigos e limita requisicoes por IP. Os timeouts sao de 10 segundos para a primeira fonte e 60 para a alternativa. Se ambas falharem, o formulario continua permitindo cadastro manual. A resposta publica de ambas nao fornece Inscricao Estadual, entao esse campo fica em branco para preenchimento manual.

Para executar os testes de fornecedores em SQLite temporario: `npm test`.

Backend Node.js (ESM) + Express + SQLite (`sqlite3`) para sincronizar contas e transações do **Banco Inter** via Pluggy, com configuração centralizada e foco em clareza para dev júnior.

## Estrutura

```text
api_banco/
  .env.example
  package.json
  database/                 # banco.sqlite (ignorado no git)
  public/
    index.html              # frontend com filtros locais corrigidos
  src/
    config/
      bancoInterConfig.js   # configuração central (porta, rotas, env, IDs Banco Inter)
    db.js                   # conexão SQLite + schema (contas, transacoes)
    pluggy.js               # cliente Pluggy e validação de UUID/accountId
    sync.js                 # regras de sync, upsert e filtros SQL locais
    server.js               # rotas Express e segurança básica
```

## Configuração centralizada

O arquivo `src/config/bancoInterConfig.js` concentra:
- Identidade do banco: `BANCO_INTER` / `Banco Inter`
- Servidor: `HOST`, `PORT`, URL local
- Rotas da API: `/health`, `/api/pluggy/sync`, `/api/contas`, `/api/transacoes`
- Leitura segura de env: `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET`, `PLUGGY_ITEM_ID`
- IDs Banco Inter: `BANCO_INTER_CONTA_CORRENTE_ID`, `BANCO_INTER_CARTAO_CREDITO_ID`
- Compatibilidade: aceita `PLUGGY_CHECKING_ACCOUNT_ID` / `PLUGGY_CREDIT_ACCOUNT_ID` se os novos não estiverem definidos

## Segurança (.env e API)

- `.env` deve permanecer no `.gitignore` (já configurado) e **nunca** deve ser commitado.
- `.env.example` contém apenas chaves/IDs não secretos; **não coloque `PLUGGY_CLIENT_SECRET` real**.
- Credenciais Pluggy são validadas **somente na sincronização** (`POST /api/pluggy/sync`), com erro claro sem vazar segredo.
- API não expõe `process.env` nem segredos; erros 5xx retornam mensagem genérica, erros 4xx retornam mensagem segura.
- Express com boas práticas básicas: `x-powered-by` desabilitado, limite de JSON, headers básicos (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`).

## Instalação e execução

```powershell
cd G:\VSCode_Trabalhos\opencode\api_banco
npm install
npm run dev
```

API: `http://localhost:3001`  
Frontend: `http://localhost:3001/`

## Rotas

- `POST /api/pluggy/sync` - sincroniza Banco Inter (item/contas/transações) no SQLite. Body/query opcional: `itemId`, `dateFrom`, `dateTo`.
- `GET /api/contas` - lista contas salvas.
- `GET /api/transacoes` - lista transações com filtros: `accountId`, `tipoConta`, `dateFrom`, `dateTo`, `categoria`.
- `POST /api/webhook/banco-inter` - webhook Pluggy/Banco Inter. Valida `X-Pluggy-Signature` (`t=<timestamp>,v1=<signature>`, HMAC-SHA256 de `<timestamp>.<rawBody>`) com `PLUGGY_WEBHOOK_SECRET` do ambiente; retorna 401 em assinatura ausente/inválida e 200 quando válida. Registra evento no SQLite sem vazar segredo.
- `GET /api/webhook/eventos` - lista eventos de webhook salvos no SQLite (rota protegida por token).

## Convenção de sinais Pluggy

- **Conta corrente (`BANK`)**: `+` entrada/crédito, `-` saída/débito.
- **Cartão (`CREDIT`)**: `+` compra/gasto aumenta fatura, `-` pagamento/estorno.

## Checklist de segurança do `.env`

- [ ] `.env` existe localmente e está listado no `.gitignore`
- [ ] `.env` não foi commitado (`git status` não mostra `.env`)
- [ ] `.env.example` não contém `PLUGGY_CLIENT_SECRET` real
- [ ] `PLUGGY_CLIENT_ID` e `PLUGGY_CLIENT_SECRET` só estão no `.env`/ambiente do servidor
- [ ] Frontend (`public/index.html`) não recebe/exibe segredos
- [ ] Logs/erros da API não expõem segredos ou `process.env`


## Webhook Pluggy (Pluggy + Banco Inter)

- **Secret:** defina `PLUGGY_WEBHOOK_SECRET` no ambiente (Vercel/.env local). Nunca commitar valor real.
- **URL final (Vercel):** `https://<seu-dominio-vercel>/api/webhook/banco-inter`
- **URL local (túnel HTTPS):** `https://<seu-tunnel>/api/webhook/banco-inter`
- **Validação:** `X-Pluggy-Signature` (`t=...,v1=...`) = HMAC-SHA256 de `<timestamp>.<rawBody>` com `PLUGGY_WEBHOOK_SECRET`, comparação com `crypto.timingSafeEqual`. Assinatura ausente/inválida/expirada → `401`; válida → `200` e registro seguro no SQLite (sem segredo no log).
- Cadastre a URL final no painel da Pluggy e selecione os eventos necessários (ex.: `item/created`, `item/updated`, `transactions/created`, `transactions/updated`, `transactions/deleted` ou `all`).

## Deploy na Vercel (importante: SQLite efêmero)

- `vercel.json` envia requests para `api/index.js` e aplica `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Disco efêmero:** na Vercel, arquivos locais não persistem entre invocações/cold starts. `database/banco.sqlite` **não** é confiável em produção.
- **Para persistência real**, migre para banco externo gerenciado e atualize `src/db.js`/camada de dados:
  - **Turso/libSQL** (SQLite gerenciado, menor atrito): criar DB, usar `@libsql/client`/driver compatível, trocar `sqlite3` por cliente libSQL, manter schema SQL.
  - **Neon/Supabase Postgres** (recomendado para produção): criar projeto, usar `DATABASE_URL` (env), trocar camada `run/get/all` por `pg`/`postgres` e adaptar SQL/PRAGMA.
  - Passos mínimos: criar DB externo → definir `DATABASE_URL` (ou credenciais Turso) na Vercel → adaptar `src/db.js` para usar o driver externo → rodar migração do schema → testar rotas.
- Enquanto estiver em SQLite local, use Vercel só para validação de fluxo; dados podem ser perdidos.
## Testes (Banco Inter + filtros locais)

### 1) Sincronização Banco Inter
```powershell
curl.exe -X POST "http://localhost:3001/api/pluggy/sync" -H "Content-Type: application/json" -d "{}"
```
Com período:
```powershell
curl.exe -X POST "http://localhost:3001/api/pluggy/sync" -H "Content-Type: application/json" -d "{\"dateFrom\":\"2026-01-01\",\"dateTo\":\"2026-11-25\"}"
```

### 2) Consultas API
```powershell
curl.exe "http://localhost:3001/api/contas"
curl.exe "http://localhost:3001/api/transacoesetipoConta=BANK&categoria=pix"
curl.exe "http://localhost:3001/api/transacoesedateFrom=2026-11-01&dateTo=2026-11-25"
```

### 3) Filtros locais no frontend (`http://localhost:3001/`)
- **Conta**: selecionar uma conta específica e depois "Todas".
- **Tipo conta**: filtrar `BANK`, depois `CREDIT`, depois "Todos".
- **Categoria**: digitar `transfer`, `TRANSFER`, `pix` etc. (busca parcial, case-insensitive).
- **Datas**: validar `De`/`Até`; transações do próprio dia `Até` devem aparecer (fim do dia `23:59:59.999`).
- **Botões**: "Aplicar filtros" atualiza a tabela sem erro no console; "Limpar filtros" limpa campos e recarrega todas.
- **Contador**: conferir "Exibindo X de Y transações".
