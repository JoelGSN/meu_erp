/*
  ============================================================
  ARQUIVO: src/db.js
  ============================================================
  PARA QUE SERVE?
  - Conectar no banco SQLite (arquivo banco.sqlite).
  - Criar as tabelas "contas" e "transacoes" se elas não existirem.
  - Fornecer funções simples para rodar SQL: run, get, all.

  DICA PARA DEV JÚNIOR:
  - SQLite guarda os dados em um arquivo local.
  - "run" = executa comando (INSERT/UPDATE/CREATE...).
  - "get" = busca 1 linha.
  - "all" = busca várias linhas.
*/

import sqlite3 from 'sqlite3';           // Biblioteca do SQLite
import path from 'node:path';             // Ajuda a montar caminhos de arquivo
import fs from 'node:fs';                 // Ajuda a criar pastas/arquivos
import { fileURLToPath } from 'node:url'; // Ajuda a descobrir pasta atual no ESM
import { AsyncLocalStorage } from 'node:async_hooks';

// Descobre a pasta onde este arquivo db.js está.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/*
  Persistencia na Vercel:
  - O disco da Vercel e efemero (somente /tmp e gravavel, e os dados somem).
  - Para producao real, use banco externo persistente (Turso/libSQL, Neon, Supabase, etc.).
  - Aqui usamos /tmp na Vercel apenas para o app nao quebrar em testes simples.
*/
const ehVercel = process.env.VERCEL === '1';
const dbPathConfigurado = process.env.API_BANCO_SQLITE_PATH
  ? path.resolve(process.env.API_BANCO_SQLITE_PATH)
  : '';
const dbDir = dbPathConfigurado
  ? path.dirname(dbPathConfigurado)
  : ehVercel
    ? path.join('/tmp', 'api_banco_db')
    : path.resolve(__dirname, '../../database');

// Caminho completo do arquivo do banco SQLite.
const dbPath = dbPathConfigurado || path.join(dbDir, 'banco.sqlite');

// Garante que a pasta database exista. Se nǜo existir, cria.
fs.mkdirSync(dbDir, { recursive: true });

if (ehVercel) {
  console.warn('[db] VERCEL=1: usando SQLite efemero em /tmp. Migre para banco externo persistente.');
}

// Ativa modo verbose do sqlite3 (mostra mais detalhes em alguns erros).
sqlite3.verbose();

// Abre/cria o arquivo do banco de dados.
const raw = new sqlite3.Database(dbPath);
const contextoTransacao = new AsyncLocalStorage();
let filaOperacoesBanco = Promise.resolve();

function enfileirarOperacao(operacao) {
  const resultado = filaOperacoesBanco.then(operacao, operacao);
  filaOperacoesBanco = resultado.then(() => undefined, () => undefined);
  return resultado;
}

/*
  FUNÇÃO: run
  - Executa SQL que não precisa devolver linhas (CREATE, INSERT, UPDATE...).
  - Retorna quantas linhas foram afetadas e o último ID inserido (quando houver).
*/
function executarRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    raw.run(sql, params, function onRun(err) {
      if (err) return reject(err); // Se deu erro, rejeita a Promise
      resolve({ changes: this.changes, lastID: this.lastID }); // Sucesso
    });
  });
}

/*
  FUNÇÃO: get
  - Busca apenas UMA linha.
  - Exemplo: verificar se já existe conta com determinado ID.
*/
function executarGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    raw.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row); // row pode ser undefined se não encontrou
    });
  });
}

/*
  FUNÇÃO: all
  - Busca VÁRIAS linhas.
  - Exemplo: listar todas as contas ou transações.
*/
function executarAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    raw.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows); // rows é um array (pode vir vazio [])
    });
  });
}

function run(sql, params = []) {
  if (contextoTransacao.getStore()) return executarRun(sql, params);
  return enfileirarOperacao(() => executarRun(sql, params));
}

function get(sql, params = []) {
  if (contextoTransacao.getStore()) return executarGet(sql, params);
  return enfileirarOperacao(() => executarGet(sql, params));
}

function all(sql, params = []) {
  if (contextoTransacao.getStore()) return executarAll(sql, params);
  return enfileirarOperacao(() => executarAll(sql, params));
}

export function withTransaction(callback) {
  if (contextoTransacao.getStore()) return Promise.resolve().then(callback);
  return enfileirarOperacao(async () => {
    await executarRun('BEGIN IMMEDIATE');
    try {
      const resultado = await contextoTransacao.run({ ativa: true }, callback);
      await executarRun('COMMIT');
      return resultado;
    } catch (erro) {
      try { await executarRun('ROLLBACK'); } catch {}
      throw erro;
    }
  });
}

/*
  FUNÇÃO: initDb
  - Cria as tabelas e índices necessários.
  - É chamada quando o servidor inicia.
  - "IF NOT EXISTS" evita erro se a tabela já existir.
*/
export async function initDb() {
  // WAL melhora desempenho em vários cenários de leitura/escrita.
  await run('PRAGMA journal_mode = WAL');

  // Garante que chaves estrangeiras sejam respeitadas pelo SQLite.
  await run('PRAGMA foreign_keys = ON');

  // Tabela de contas do Banco Inter (corrente/cartão etc.).
  await run(`
    CREATE TABLE IF NOT EXISTS contas (
      id TEXT PRIMARY KEY,          -- ID da conta vindo da Pluggy (único)
      item_id TEXT NOT NULL,        -- ID da conexão Pluggy (item)
      tipo TEXT,                    -- Ex.: BANK, CREDIT
      subtipo TEXT,                 -- Ex.: CHECKING_ACCOUNT, CREDIT_CARD
      nome TEXT,                    -- Nome da conta
      numero TEXT,                  -- Número/identificação da conta/cartão
      saldo REAL,                   -- Saldo atual
      limite_disponivel REAL,       -- Limite disponível (cartão)
      limite_total REAL,            -- Limite total (cartão)
      atualizado_em TEXT NOT NULL   -- Data/hora da última atualização
    )
  `);

  // Tabela de transações (extrato).
  await run(`
    CREATE TABLE IF NOT EXISTS transacoes (
      id TEXT PRIMARY KEY,          -- ID da transação vindo da Pluggy (único)
      account_id TEXT NOT NULL,     -- ID da conta dona da transação
      tipo_conta TEXT,              -- BANK ou CREDIT (ajuda no filtro)
      data TEXT NOT NULL,           -- Data da transação em ISO
      descricao TEXT,               -- Descrição da transação
      valor REAL NOT NULL,          -- Valor (positivo/negativo conforme Pluggy)
      categoria TEXT,               -- Categoria da transação
      metodo_pagamento TEXT,        -- Ex.: PIX, TRANSFER etc.
      dados_brutos_json TEXT,       -- JSON completo original (útil para auditoria/debug)

      -- Se uma conta for apagada, apaga transações vinculadas (cascata).
      FOREIGN KEY (account_id) REFERENCES contas(id) ON DELETE CASCADE
    )
  `);

  // Tabela de auditoria de eventos de webhook (Pluggy/Banco Inter).
  // IMPORTANTE: não armazena segredo/assinatura bruta, apenas metadados seguros.
  await run(`
    CREATE TABLE IF NOT EXISTS eventos_webhook_banco_inter (
      id TEXT PRIMARY KEY,          -- ID interno do evento (UUID)
      evento TEXT,                  -- Nome/tipo do evento (quando informado)
      assinatura_valida INTEGER NOT NULL DEFAULT 0, -- 1 = válida, 0 = inválida
      payload_json TEXT NOT NULL,   -- Payload recebido (JSON serializado)
      recebido_em TEXT NOT NULL,    -- Data/hora ISO de recebimento
      event_id_externo TEXT,        -- eventId/svix-id do provedor (dedupe)
      provedor TEXT,                -- PLUGGY / BANCO_INTER / DESCONHECIDO
      payment_request_id TEXT,      -- Associação com cobranca Pix, quando aplicável
      status_processamento TEXT,    -- RECEBIDO/PROCESSADO/IGNORADO_DUPLICADO/IGNORADO_INVALIDO/ERRO
      processado_em TEXT,           -- Data/hora do processamento
      assinatura_formato TEXT,      -- PLUGGY_X_SIGNATURE / SVIX / HMAC_DIRETO
      detalhes_processamento_json TEXT -- Diagnóstico seguro (sem segredos)
    )
  `);

  // Tabela de cobranças Pix de RECEBIMENTO (Pluggy Payments / Banco Inter recebedor).
  await run(`
    CREATE TABLE IF NOT EXISTS cobrancas_pix (
      id TEXT PRIMARY KEY,          -- ID da cobrança na Pluggy (payment request)
      recipient_id TEXT,            -- ID do recebedor Banco Inter na Pluggy
      valor REAL NOT NULL,          -- Valor a receber (R$)
      descricao TEXT,               -- Descrição informada pelo lojista
      status TEXT,                  -- Status retornado pela Pluggy
      link_pagamento TEXT,          -- URL de pagamento (paymentUrl), quando existir
      qr_code_pix TEXT,             -- QR Code/payload EMV retornado pela Pluggy (quando houver)
      pix_copia_e_cola TEXT,        -- Código Pix copia-e-cola/BR Code para o cliente pagar
      payload_json TEXT,            -- Payload bruto para auditoria/debug
      criado_em TEXT NOT NULL,      -- Data/hora de criação local
      atualizado_em TEXT NOT NULL,  -- Data/hora da última atualização local
        concluido_em TEXT             -- Data/hora de conclusão (quando status concluído)
    )
  `);

  // Migração leve: adiciona colunas novas se o banco antigo já existir.
  const colunasCobrancas = await all("PRAGMA table_info(cobrancas_pix)");
  const nomesColunas = new Set(colunasCobrancas.map((c) => c.name));
  if (!nomesColunas.has('qr_code_pix')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN qr_code_pix TEXT');
  }
  if (!nomesColunas.has('pix_copia_e_cola')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN pix_copia_e_cola TEXT');
  }
  if (!nomesColunas.has('concluido_em')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN concluido_em TEXT');
  }
  if (!nomesColunas.has('origem_meio_pagamento')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN origem_meio_pagamento TEXT');
  }
  if (!nomesColunas.has('status_confirmacao_financeira')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN status_confirmacao_financeira TEXT');
  }
  if (!nomesColunas.has('confirmado_em')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN confirmado_em TEXT');
  }
  if (!nomesColunas.has('confirmacao_fonte')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN confirmacao_fonte TEXT');
  }
  if (!nomesColunas.has('banco_id')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN banco_id TEXT');
  }
  if (!nomesColunas.has('banco_nome')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN banco_nome TEXT');
  }
  if (!nomesColunas.has('chave_pix_id')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN chave_pix_id TEXT');
  }
  if (!nomesColunas.has('chave_pix_apelido')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN chave_pix_apelido TEXT');
  }
  if (!nomesColunas.has('chave_pix_tipo')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN chave_pix_tipo TEXT');
  }
  if (!nomesColunas.has('chave_pix_identificacao')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN chave_pix_identificacao TEXT');
  }

  if (!nomesColunas.has('cobrar_de')) {
    await run('ALTER TABLE cobrancas_pix ADD COLUMN cobrar_de TEXT');
  }

  // Tabela de Chaves Pix cadastradas pelo usuário (editáveis pela interface).
  await run(`
    CREATE TABLE IF NOT EXISTS chaves_pix (
      id TEXT PRIMARY KEY,
      apelido TEXT NOT NULL,
      tipo TEXT NOT NULL,
      chave TEXT NOT NULL UNIQUE,
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_chaves_pix_tipo ON chaves_pix(tipo)');

  // Tabela de Bancos/Contas cadastrados pelo usuário (editáveis pela interface).
  // Observação de segurança: "documento" nunca deve ser exposto em texto completo nas respostas/logs.
  await run(`
    CREATE TABLE IF NOT EXISTS bancos_cadastrados (
      id TEXT PRIMARY KEY,
      nome_banco TEXT NOT NULL,
      item_id TEXT NOT NULL,
      agencia TEXT NOT NULL,
      conta TEXT NOT NULL,
      tipo_conta TEXT NOT NULL DEFAULT 'CHECKING_ACCOUNT',
      nome_titular TEXT NOT NULL,
      documento TEXT NOT NULL,
      documento_mascarado TEXT NOT NULL,
      ispb TEXT NOT NULL,
      cidade_recebedor TEXT NOT NULL DEFAULT 'SAO PAULO',
      payment_institution_id TEXT NOT NULL,
      instituicao_nome_pluggy TEXT,
      recipient_id TEXT,
      logo_url TEXT,
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_bancos_cadastrados_ispb ON bancos_cadastrados(ispb)');

  const colunasBancos = await all("PRAGMA table_info(bancos_cadastrados)");
  const nomesColunasBancos = new Set(colunasBancos.map((c) => c.name));
  if (!nomesColunasBancos.has('logo_url')) {
    await run('ALTER TABLE bancos_cadastrados ADD COLUMN logo_url TEXT');
  }

  // Backfill seguro de legado: preserva histórico e marca QR local como não oficial.
  await run(`
    UPDATE cobrancas_pix
    SET origem_meio_pagamento = 'LEGADO_LOCAL'
    WHERE (origem_meio_pagamento IS NULL OR origem_meio_pagamento = '')
      AND payload_json LIKE '%"pixCopiaEColaGeradoLocalmente":true%'
  `);

  const colunasEventos = await all("PRAGMA table_info(eventos_webhook_banco_inter)");
  const nomesColunasEventos = new Set(colunasEventos.map((c) => c.name));
  const colunasEventosNecessarias = [
    ['event_id_externo', 'TEXT'],
    ['provedor', 'TEXT'],
    ['payment_request_id', 'TEXT'],
    ['status_processamento', 'TEXT'],
    ['processado_em', 'TEXT'],
    ['assinatura_formato', 'TEXT'],
    ['detalhes_processamento_json', 'TEXT'],
  ];
  for (const [nome, tipo] of colunasEventosNecessarias) {
    if (!nomesColunasEventos.has(nome)) {
      await run(`ALTER TABLE eventos_webhook_banco_inter ADD COLUMN ${nome} ${tipo}`);
    }
  }

  await run(`
    CREATE TABLE IF NOT EXISTS grupos_caixa (
      id TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      tipo TEXT NOT NULL,
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_grupos_caixa_tipo ON grupos_caixa(tipo)');

  await run(`
    CREATE TABLE IF NOT EXISTS categorias_produtos_codigos (
      codigo INTEGER PRIMARY KEY AUTOINCREMENT,
      reservado_em TEXT NOT NULL
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS categorias_produtos (
      id TEXT PRIMARY KEY,
      codigo INTEGER NOT NULL UNIQUE,
      nome TEXT NOT NULL,
      nome_normalizado TEXT NOT NULL UNIQUE,
      descricao TEXT,
      status TEXT NOT NULL DEFAULT 'ATIVA' CHECK (status IN ('ATIVA', 'INATIVA')),
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL,
      FOREIGN KEY (codigo) REFERENCES categorias_produtos_codigos(codigo) ON DELETE RESTRICT
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_categorias_produtos_nome ON categorias_produtos(nome COLLATE NOCASE)');
  await run('CREATE INDEX IF NOT EXISTS idx_categorias_produtos_status ON categorias_produtos(status)');

  await run(`
    CREATE TABLE IF NOT EXISTS produtos_codigos (
      codigo INTEGER PRIMARY KEY AUTOINCREMENT,
      reservado_em TEXT NOT NULL
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS produtos (
      id TEXT PRIMARY KEY,
      codigo INTEGER NOT NULL UNIQUE,
      operacao_criacao_id TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      nome TEXT NOT NULL,
      descricao TEXT,
      categoria_id TEXT,
      unidade_medida TEXT NOT NULL CHECK (unidade_medida IN ('UN','KG','G','LT','ML','MT','M2','M3','CX','PCT','FD','PAR','RL','SC')),
      marca TEXT,
      modelo TEXT,
      codigo_barras TEXT,
      status TEXT NOT NULL DEFAULT 'ATIVO' CHECK (status IN ('ATIVO', 'INATIVO')),
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL,
      FOREIGN KEY (codigo) REFERENCES produtos_codigos(codigo) ON DELETE RESTRICT,
      FOREIGN KEY (categoria_id) REFERENCES categorias_produtos(id) ON DELETE RESTRICT
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_produtos_nome ON produtos(nome COLLATE NOCASE)');
  await run('CREATE INDEX IF NOT EXISTS idx_produtos_categoria ON produtos(categoria_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_produtos_status ON produtos(status)');
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS ux_produtos_codigo_barras_ativos
    ON produtos(codigo_barras) WHERE status = 'ATIVO' AND codigo_barras IS NOT NULL AND codigo_barras <> ''`);
  await run(`
    CREATE TABLE IF NOT EXISTS movimentacoes_estoque (
      id TEXT PRIMARY KEY,
      produto_id TEXT NOT NULL,
      tipo TEXT NOT NULL CHECK (tipo IN ('SALDO_INICIAL','ENTRADA','SAIDA','AJUSTE')),
      quantidade_micros INTEGER NOT NULL CHECK (quantidade_micros > 0),
      unidade_medida TEXT NOT NULL CHECK (unidade_medida IN ('UN','KG','G','LT','ML','MT','M2','M3','CX','PCT','FD','PAR','RL','SC')),
      efeito INTEGER NOT NULL CHECK (efeito IN (-1, 1)),
      saldo_resultante_micros INTEGER NOT NULL CHECK (saldo_resultante_micros >= 0),
      motivo TEXT NOT NULL,
      referencia TEXT,
      usuario_id TEXT,
      usuario_nome TEXT,
      operacao_id TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      criado_em TEXT NOT NULL,
      FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_movimentacoes_estoque_produto_data ON movimentacoes_estoque(produto_id, criado_em DESC)');
  await run('CREATE INDEX IF NOT EXISTS idx_movimentacoes_estoque_tipo_data ON movimentacoes_estoque(tipo, criado_em DESC)');
  await run(`
    CREATE TABLE IF NOT EXISTS produtos_historico_unidade (
      id TEXT PRIMARY KEY,
      produto_id TEXT NOT NULL,
      unidade_anterior TEXT NOT NULL,
      unidade_nova TEXT NOT NULL,
      saldo_anterior_micros INTEGER NOT NULL CHECK (saldo_anterior_micros >= 0),
      saldo_novo_micros INTEGER NOT NULL CHECK (saldo_novo_micros >= 0),
      motivo TEXT NOT NULL,
      usuario_id TEXT,
      usuario_nome TEXT,
      operacao_id TEXT NOT NULL UNIQUE,
      criado_em TEXT NOT NULL,
      FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_produtos_historico_unidade_produto_data ON produtos_historico_unidade(produto_id, criado_em DESC)');
  await run(`CREATE TRIGGER IF NOT EXISTS trg_movimentacoes_estoque_bloquear_alteracao
    BEFORE UPDATE ON movimentacoes_estoque BEGIN
      SELECT RAISE(ABORT, 'Movimentações de estoque são imutáveis.');
    END`);
  await run(`CREATE TRIGGER IF NOT EXISTS trg_movimentacoes_estoque_bloquear_exclusao
    BEFORE DELETE ON movimentacoes_estoque BEGIN
      SELECT RAISE(ABORT, 'Movimentações de estoque não podem ser excluídas.');
    END`);

  await run(`
    CREATE TABLE IF NOT EXISTS fornecedores (
      id TEXT PRIMARY KEY,
      tipo_pessoa TEXT NOT NULL CHECK (tipo_pessoa IN ('F', 'J')),
      cpf TEXT UNIQUE,
      cnpj TEXT UNIQUE,
      razao_social TEXT,
      nome_fantasia TEXT,
      nome_completo TEXT,
      nome_sistema TEXT NOT NULL,
      situacao_cadastral TEXT,
      inscricao_estadual TEXT,
      telefone TEXT,
      email TEXT,
      cep TEXT,
      logradouro TEXT,
      numero TEXT,
      complemento TEXT,
      bairro TEXT,
      municipio TEXT,
      uf TEXT,
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL,
      CHECK (
        (tipo_pessoa = 'F' AND cpf IS NOT NULL AND cnpj IS NULL AND nome_completo IS NOT NULL)
        OR (tipo_pessoa = 'J' AND cnpj IS NOT NULL AND cpf IS NULL)
      )
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS fornecedores_codigos (
      codigo INTEGER PRIMARY KEY AUTOINCREMENT,
      fornecedor_id TEXT NOT NULL UNIQUE,
      FOREIGN KEY (fornecedor_id) REFERENCES fornecedores(id) ON DELETE CASCADE
    )
  `);
  await run(`
    INSERT OR IGNORE INTO fornecedores_codigos (fornecedor_id)
    SELECT id FROM fornecedores ORDER BY criado_em ASC, id ASC
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_fornecedores_nome_sistema ON fornecedores(nome_sistema COLLATE NOCASE)');
  await run('CREATE INDEX IF NOT EXISTS idx_fornecedores_tipo_pessoa ON fornecedores(tipo_pessoa)');

  const colunasTransacoes = await all("PRAGMA table_info(transacoes)");
  const nomesColunasTransacoes = new Set(colunasTransacoes.map((c) => c.name));
  if (!nomesColunasTransacoes.has('grupo_caixa_id')) {
    await run('ALTER TABLE transacoes ADD COLUMN grupo_caixa_id TEXT');
  }
  if (!nomesColunasTransacoes.has('grupo_caixa_texto')) {
    await run('ALTER TABLE transacoes ADD COLUMN grupo_caixa_texto TEXT');
  }

  // Índices deixam as consultas por filtro mais rápidas.
  await run('CREATE INDEX IF NOT EXISTS idx_transacoes_account_id ON transacoes(account_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_transacoes_data ON transacoes(data)');
  await run('CREATE INDEX IF NOT EXISTS idx_transacoes_tipo_conta ON transacoes(tipo_conta)');
  await run('CREATE INDEX IF NOT EXISTS idx_transacoes_categoria ON transacoes(categoria)');
  await run('CREATE INDEX IF NOT EXISTS idx_eventos_webhook_banco_inter_recebido_em ON eventos_webhook_banco_inter(recebido_em)');
  await run('CREATE INDEX IF NOT EXISTS idx_eventos_webhook_banco_inter_event_id ON eventos_webhook_banco_inter(event_id_externo)');
  await run('CREATE INDEX IF NOT EXISTS idx_eventos_webhook_banco_inter_payment_request ON eventos_webhook_banco_inter(payment_request_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_cobrancas_pix_criado_em ON cobrancas_pix(criado_em)');

  // Tabela do proprietário (usuário único). Senha armazenada como hash+salt (nunca texto puro).
  await run(`
    CREATE TABLE IF NOT EXISTS usuarios_proprietario (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL
    )
  `);

  // Sessões autenticadas (token aleatório; apenas hash no banco).
  const sessaoSqlRow = await get(`SELECT sql FROM sqlite_master WHERE type='table' AND name='sessoes_autenticacao'`);
  const sessaoSql = String(sessaoSqlRow?.sql || '');
  if (sessaoSql && /FOREIGN KEY/i.test(sessaoSql)) {
    await withTransaction(async () => {
      await run(`CREATE TABLE IF NOT EXISTS sessoes_autenticacao_novo (
        id TEXT PRIMARY KEY,
        usuario_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        criado_em TEXT NOT NULL,
        expira_em TEXT NOT NULL,
        revogado_em TEXT
      )`);
      await run(`INSERT OR IGNORE INTO sessoes_autenticacao_novo (id, usuario_id, token_hash, criado_em, expira_em, revogado_em)
                 SELECT id, usuario_id, token_hash, criado_em, expira_em, revogado_em FROM sessoes_autenticacao`);
      await run('DROP TABLE sessoes_autenticacao');
      await run('ALTER TABLE sessoes_autenticacao_novo RENAME TO sessoes_autenticacao');
    });
  } else {
    await run(`
      CREATE TABLE IF NOT EXISTS sessoes_autenticacao (
        id TEXT PRIMARY KEY,
        usuario_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        criado_em TEXT NOT NULL,
        expira_em TEXT NOT NULL,
        revogado_em TEXT
      )
    `);
  }
  await run('CREATE INDEX IF NOT EXISTS idx_sessoes_autenticacao_token_hash ON sessoes_autenticacao(token_hash)');
  await run('CREATE INDEX IF NOT EXISTS idx_sessoes_autenticacao_expira_em ON sessoes_autenticacao(expira_em)');

    // Usuarios (multiusuario) + flags por modulo.
  await run(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      nome_exibicao TEXT,
      perfil TEXT NOT NULL DEFAULT 'OPERADOR',
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      ativo INTEGER NOT NULL DEFAULT 1,
      flag_extrato INTEGER NOT NULL DEFAULT 0,
      flag_recebimento INTEGER NOT NULL DEFAULT 0,
      flag_cadastros INTEGER NOT NULL DEFAULT 0,
      flag_opcoes INTEGER NOT NULL DEFAULT 0,
      flag_conciliacao INTEGER NOT NULL DEFAULT 0,
      flag_validacao_pix INTEGER NOT NULL DEFAULT 0,
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_usuarios_username ON usuarios(username)');

  const colunasUsuarios = await all("PRAGMA table_info(usuarios)");
  const nomesColunasUsuarios = new Set(colunasUsuarios.map((c) => c.name));
  if (!nomesColunasUsuarios.has('flag_validacao_pix')) {
    await run('ALTER TABLE usuarios ADD COLUMN flag_validacao_pix INTEGER NOT NULL DEFAULT 0');
  }
  await run("UPDATE usuarios SET flag_validacao_pix = 1 WHERE perfil = 'PROPRIETARIO' AND (flag_validacao_pix IS NULL OR flag_validacao_pix = 0)");

  // Auditoria de acesso e acoes (retencao aproximada de 5 dias).
  await run(`
    CREATE TABLE IF NOT EXISTS logs_acesso (
      id TEXT PRIMARY KEY,
      usuario_id TEXT,
      username TEXT,
      acao TEXT NOT NULL,
      detalhe TEXT,
      ip TEXT,
      criado_em TEXT NOT NULL
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_logs_acesso_criado_em ON logs_acesso(criado_em)');
  await run('CREATE INDEX IF NOT EXISTS idx_logs_acesso_usuario_id ON logs_acesso(usuario_id)');

  // Configuracoes simples (flags do sistema).
  await run(`
    CREATE TABLE IF NOT EXISTS configuracoes_sistema (
      chave TEXT PRIMARY KEY,
      valor TEXT NOT NULL,
      atualizado_em TEXT NOT NULL
    )
  `);

  // Conciliacao (Extrato x Cobrancas Pix) - modulo separado.
  await run(`
    CREATE TABLE IF NOT EXISTS conciliacoes (
      id TEXT PRIMARY KEY,
      grupo_numero INTEGER NOT NULL,
      tipo TEXT NOT NULL DEFAULT 'MANUAL',
      observacao TEXT,
      criado_por TEXT,
      criado_em TEXT NOT NULL
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_conciliacoes_grupo ON conciliacoes(grupo_numero)');
  await run(`
    CREATE TABLE IF NOT EXISTS conciliacao_itens (
      id TEXT PRIMARY KEY,
      conciliacao_id TEXT NOT NULL,
      lado TEXT NOT NULL,
      referencia_id TEXT NOT NULL,
      valor REAL,
      criado_em TEXT NOT NULL,
      FOREIGN KEY (conciliacao_id) REFERENCES conciliacoes(id) ON DELETE CASCADE
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_conciliacao_itens_ref ON conciliacao_itens(lado, referencia_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_conciliacao_itens_conc ON conciliacao_itens(conciliacao_id)');

  // Dedupe seguro de webhook: cria indice unico parcial apenas se nao houver duplicidade.
  const duplicadosWebhook = await get(`
    SELECT provedor, event_id_externo, COUNT(*) AS qtd
    FROM eventos_webhook_banco_inter
    WHERE event_id_externo IS NOT NULL AND event_id_externo <> ''
    GROUP BY provedor, event_id_externo
    HAVING COUNT(*) > 1
    LIMIT 1
  `);
  if (duplicadosWebhook) {
    throw new Error(
      'Migração interrompida: duplicidade de event_id_externo em eventos_webhook_banco_inter. Nenhum dado foi apagado; saneie manualmente antes de criar índice UNIQUE.'
    );
  }
  await run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_eventos_webhook_provedor_event_id
    ON eventos_webhook_banco_inter(provedor, event_id_externo)
    WHERE event_id_externo IS NOT NULL AND event_id_externo <> ''
  `);
}

/*
  FUNÇÃO: closeDb
  - Fecha a conexão com o banco.
  - Útil em testes/scripts; no servidor rodando contínuo normalmente não é necessário.
*/
export async function closeDb() {
  return new Promise((resolve, reject) => {
    raw.close((err) => (err ? reject(err) : resolve()));
  });
}

// Exporta funções utilitárias e o caminho do banco.
export { run, get, all, dbPath };
