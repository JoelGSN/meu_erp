# Passo a Passo — Deploy na Vercel (Node.js + Express + SQLite / Turso)

Este guia resume todos os ajustes feitos no projeto para rodar sem erros na Vercel.

## 1. `vercel.json` sem BOM e com arquivos estáticos incluídos
- Salvar o `vercel.json` em **UTF-8 sem BOM** (sem bytes invisíveis antes do `{`).
- Garantir `functions.api/index.js.includeFiles` com `frontend/**` e `rewrites` para `/api/index.js`.

## 2. Entrypoint `api/index.js` e `server.js` compatíveis com Serverless
- No `api/index.js`, carregar o `server.js` sob demanda dentro de `try/catch` para expor erros reais em JSON em vez de `500 FUNCTION_INVOCATION_FAILED`.
- No `server.js`, quando `process.env.VERCEL === '1'`:
  - Não chamar `process.exit(1)` em erros de startup (relançar o erro para o `api/index.js`).
  - Não chamar `app.listen(...)` nem workers contínuos.
  - Não executar `encerrarTodasSessoes()` no cold start (senão uma instância nova derruba o login de quem acabou de entrar em outra).

## 3. Versão do Node (`package.json`)
- Definir `"engines": { "node": ">=22.0.0" }`.

## 4. SQLite sem depender de compilação nativa + SQL padrão
- Manter fallback para `node:sqlite` (`DatabaseSync`) na camada de conexão caso o binário nativo do `sqlite3` seja bloqueado no build da Vercel.
- Usar sempre **aspas simples** em literais SQL (ex.: `WHERE tipo='ESTORNO'`), nunca aspas duplas.

## 5. Banco Persistente com Turso (`@libsql/client`)
- Instalar `@libsql/client` e usar `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` quando configurados (o `/tmp` da Vercel é temporário e isolado por instância).
- Limpar espaços e quebras de linha das variáveis com `.replace(/\s+/g, '').trim()` antes de criar o client.
- Configurar `TURSO_DATABASE_URL` e `TURSO_AUTH_TOKEN` em **Settings → Environment Variables** na Vercel e rodar as migrações/importação inicial dos dados.
