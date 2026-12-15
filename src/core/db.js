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
  const colunasMovimentacoes = new Set((await all('PRAGMA table_info(movimentacoes_estoque)')).map((c) => c.name));
  if (!colunasMovimentacoes.has('deposito_id')) {
    await run('ALTER TABLE movimentacoes_estoque ADD COLUMN deposito_id TEXT');
  }
  if (!colunasMovimentacoes.has('data_movimentacao')) {
    await run('ALTER TABLE movimentacoes_estoque ADD COLUMN data_movimentacao TEXT');
  }
  if (!colunasMovimentacoes.has('motivo_id')) {
    await run('ALTER TABLE movimentacoes_estoque ADD COLUMN motivo_id TEXT');
  }
  if (!colunasMovimentacoes.has('observacoes')) {
    await run('ALTER TABLE movimentacoes_estoque ADD COLUMN observacoes TEXT');
  }
  if (!colunasMovimentacoes.has('origem')) {
    await run("ALTER TABLE movimentacoes_estoque ADD COLUMN origem TEXT DEFAULT 'MANUAL'");
  }
  await run('CREATE INDEX IF NOT EXISTS idx_movimentacoes_estoque_deposito ON movimentacoes_estoque(deposito_id, produto_id)');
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

  await run(`CREATE TABLE IF NOT EXISTS depositos_codigos (
    codigo INTEGER PRIMARY KEY AUTOINCREMENT,
    reservado_em TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS depositos (
    id TEXT PRIMARY KEY,
    codigo INTEGER NOT NULL UNIQUE,
    nome TEXT NOT NULL,
    nome_normalizado TEXT NOT NULL UNIQUE,
    descricao TEXT,
    responsavel TEXT,
    observacoes TEXT,
    status TEXT NOT NULL DEFAULT 'ATIVO' CHECK (status IN ('ATIVO', 'INATIVO')),
    criado_por TEXT,
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL,
    FOREIGN KEY (codigo) REFERENCES depositos_codigos(codigo) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_depositos_status_nome ON depositos(status, nome COLLATE NOCASE)');
  await run(`CREATE TABLE IF NOT EXISTS estoque_transferencias (
    id TEXT PRIMARY KEY,
    produto_id TEXT NOT NULL,
    deposito_origem_id TEXT,
    deposito_destino_id TEXT NOT NULL,
    quantidade_micros INTEGER NOT NULL CHECK (quantidade_micros > 0),
    unidade_medida TEXT NOT NULL,
    motivo TEXT NOT NULL,
    referencia TEXT,
    usuario_id TEXT,
    usuario_nome TEXT,
    operacao_id TEXT NOT NULL UNIQUE,
    payload_hash TEXT NOT NULL,
    criado_em TEXT NOT NULL,
    FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT,
    FOREIGN KEY (deposito_origem_id) REFERENCES depositos(id) ON DELETE RESTRICT,
    FOREIGN KEY (deposito_destino_id) REFERENCES depositos(id) ON DELETE RESTRICT,
    CHECK (deposito_origem_id IS NULL OR deposito_origem_id <> deposito_destino_id)
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_estoque_transferencias_produto_data ON estoque_transferencias(produto_id, criado_em DESC)');
  await run(`CREATE TRIGGER IF NOT EXISTS trg_estoque_transferencias_bloquear_alteracao
    BEFORE UPDATE ON estoque_transferencias BEGIN
      SELECT RAISE(ABORT, 'Transferências de estoque são imutáveis.');
    END`);
  await run(`CREATE TRIGGER IF NOT EXISTS trg_estoque_transferencias_bloquear_exclusao
    BEFORE DELETE ON estoque_transferencias BEGIN
      SELECT RAISE(ABORT, 'Transferências de estoque não podem ser excluídas.');
    END`);
  const colunasTransferencias = new Set((await all('PRAGMA table_info(estoque_transferencias)')).map((c) => c.name));
  if (!colunasTransferencias.has('data_movimentacao')) {
    await run('ALTER TABLE estoque_transferencias ADD COLUMN data_movimentacao TEXT');
  }
  if (!colunasTransferencias.has('observacoes')) {
    await run('ALTER TABLE estoque_transferencias ADD COLUMN observacoes TEXT');
  }

  await run(`CREATE TABLE IF NOT EXISTS motivos_movimentacao_codigos (
    codigo INTEGER PRIMARY KEY AUTOINCREMENT,
    reservado_em TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS motivos_movimentacao (
    id TEXT PRIMARY KEY,
    codigo INTEGER NOT NULL UNIQUE,
    descricao TEXT NOT NULL,
    descricao_normalizada TEXT NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('ENTRADA', 'SAIDA', 'AJUSTE')),
    status TEXT NOT NULL DEFAULT 'ATIVO' CHECK (status IN ('ATIVO', 'INATIVO')),
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL,
    FOREIGN KEY (codigo) REFERENCES motivos_movimentacao_codigos(codigo) ON DELETE RESTRICT,
    UNIQUE (tipo, descricao_normalizada)
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_motivos_movimentacao_tipo_status ON motivos_movimentacao(tipo, status, descricao COLLATE NOCASE)');
  const qtdMotivos = await get('SELECT COUNT(*) AS total FROM motivos_movimentacao');
  if (Number(qtdMotivos?.total || 0) === 0) {
    const agoraMotivos = new Date().toISOString();
    const motivosPadrao = [
      ['ENTRADA', 'Entrada manual'],
      ['ENTRADA', 'Devolução'],
      ['ENTRADA', 'Bonificação'],
      ['ENTRADA', 'Ajuste de entrada'],
      ['ENTRADA', 'Outros'],
      ['SAIDA', 'Consumo interno'],
      ['SAIDA', 'Perda'],
      ['SAIDA', 'Avaria'],
      ['SAIDA', 'Devolução'],
      ['SAIDA', 'Baixa manual'],
      ['SAIDA', 'Outros'],
      ['AJUSTE', 'Ajuste de inventário'],
      ['AJUSTE', 'Correção de saldo'],
      ['AJUSTE', 'Avaria / quebra identificada'],
      ['AJUSTE', 'Outros'],
    ];
    for (const [tipoMotivo, descMotivo] of motivosPadrao) {
      const codRes = await run('INSERT INTO motivos_movimentacao_codigos (reservado_em) VALUES (?)', [agoraMotivos]);
      await run(
        `INSERT INTO motivos_movimentacao (id, codigo, descricao, descricao_normalizada, tipo, status, criado_em, atualizado_em)
         VALUES (?, ?, ?, ?, ?, 'ATIVO', ?, ?)`,
        [crypto.randomUUID(), codRes.lastID, descMotivo, descMotivo.normalize('NFC').toLocaleLowerCase('pt-BR'), tipoMotivo, agoraMotivos, agoraMotivos]
      );
    }
  }

  await run(`CREATE TABLE IF NOT EXISTS tipos_documento_codigos (
    codigo INTEGER PRIMARY KEY AUTOINCREMENT,
    reservado_em TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS tipos_documento (
    id TEXT PRIMARY KEY,
    codigo INTEGER NOT NULL UNIQUE,
    sigla TEXT NOT NULL,
    sigla_normalizada TEXT NOT NULL UNIQUE,
    nome TEXT NOT NULL,
    categoria TEXT NOT NULL DEFAULT 'FISCAL' CHECK (categoria IN ('FISCAL', 'TRIBUTARIO', 'FINANCEIRO', 'COMERCIAL', 'OUTRO')),
    modelo_fiscal TEXT,
    exige_chave_acesso INTEGER NOT NULL DEFAULT 0 CHECK (exige_chave_acesso IN (0, 1)),
    exige_numero INTEGER NOT NULL DEFAULT 1 CHECK (exige_numero IN (0, 1)),
    descricao TEXT,
    status TEXT NOT NULL DEFAULT 'ATIVO' CHECK (status IN ('ATIVO', 'INATIVO')),
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL,
    FOREIGN KEY (codigo) REFERENCES tipos_documento_codigos(codigo) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_tipos_documento_cat_status ON tipos_documento(categoria, status, sigla COLLATE NOCASE)');
  const qtdTiposDoc = await get('SELECT COUNT(*) AS total FROM tipos_documento');
  if (Number(qtdTiposDoc?.total || 0) === 0) {
    const agoraDoc = new Date().toISOString();
    const docsPadrao = [
      ['NF-e', 'Nota Fiscal Eletrônica', 'FISCAL', '55', 1, 1, 'Documento fiscal eletrônico de mercadorias (modelo 55).'],
      ['NFS-e', 'Nota Fiscal de Serviço Eletrônica', 'FISCAL', 'NFS-e', 0, 1, 'Documento fiscal municipal para prestação de serviços.'],
      ['NFC-e', 'Nota Fiscal de Consumidor Eletrônica', 'FISCAL', '65', 1, 1, 'Documento fiscal eletrônico de varejo ao consumidor (modelo 65).'],
      ['CT-e', 'Conhecimento de Transporte Eletrônico', 'FISCAL', '57', 1, 1, 'Documento fiscal de prestação de serviço de transporte de cargas (modelo 57).'],
      ['CT-e OS', 'Conhecimento de Transporte Eletrônico OS', 'FISCAL', '67', 1, 1, 'CT-e para outros serviços (modelo 67).'],
      ['MDF-e', 'Manifesto Eletrônico de Documentos Fiscais', 'FISCAL', '58', 1, 1, 'Manifesto eletrônico de cargas (modelo 58).'],
      ['NF-e Avulsa', 'Nota Fiscal Avulsa', 'FISCAL', '55', 0, 1, 'Nota fiscal avulsa emitida por órgão fazendário.'],
      ['NF Modelo 1/1A', 'Nota Fiscal Modelo 1/1A', 'FISCAL', '01', 0, 1, 'Nota fiscal em papel modelo 1 ou 1A.'],
      ['NF Produtor', 'Nota Fiscal de Produtor Rural', 'FISCAL', '04', 0, 1, 'Nota fiscal de produtor rural (modelo 04).'],
      ['CF-e SAT', 'Cupom Fiscal Eletrônico SAT', 'FISCAL', '59', 1, 1, 'Cupom fiscal eletrônico emitido via SAT (modelo 59).'],
      ['Cupom Fiscal', 'Cupom Fiscal ECF', 'FISCAL', '2D', 0, 1, 'Cupom fiscal emitido em emissor ECF.'],
      ['NFCom', 'Nota Fiscal Fatura de Serviços de Comunicação', 'FISCAL', '62', 1, 1, 'Nota fiscal eletrônica de comunicação e telecomunicação (modelo 62).'],
      ['NF3-e', 'Nota Fiscal de Energia Elétrica Eletrônica', 'FISCAL', '66', 1, 1, 'Nota fiscal eletrônica de energia elétrica (modelo 66).'],
      ['DARF', 'Documento de Arrecadação de Receitas Federais', 'TRIBUTARIO', null, 0, 1, 'Guia de pagamento de tributos federais.'],
      ['DAS', 'Documento de Arrecadação do Simples Nacional', 'TRIBUTARIO', null, 0, 1, 'Guia única de arrecadação do Simples Nacional.'],
      ['GNRE', 'Guia Nacional de Recolhimento de Tributos Estaduais', 'TRIBUTARIO', null, 0, 1, 'Guia para recolhimento de tributos estaduais em outras UFs.'],
      ['GPS', 'Guia da Previdência Social', 'TRIBUTARIO', null, 0, 1, 'Guia de recolhimento previdenciário.'],
      ['GRF / FGTS', 'Guia de Recolhimento do FGTS', 'TRIBUTARIO', null, 0, 1, 'Guia de recolhimento do FGTS.'],
      ['DAE / DARE', 'Documento de Arrecadação Estadual', 'TRIBUTARIO', null, 0, 1, 'Guia de arrecadação estadual (ICMS, taxas estaduais).'],
      ['DAM', 'Documento de Arrecadação Municipal', 'TRIBUTARIO', null, 0, 1, 'Guia de arrecadação municipal (ISS, IPTU, taxas).'],
      ['Boleto', 'Boleto Bancário', 'FINANCEIRO', null, 0, 1, 'Título de cobrança bancária.'],
      ['Fatura', 'Fatura Comercial / Serviços', 'FINANCEIRO', null, 0, 1, 'Fatura consolidada de cobrança comercial ou de serviços.'],
      ['Duplicata', 'Duplicata Mercantil', 'FINANCEIRO', null, 0, 1, 'Título de crédito mercantil.'],
      ['Nota de Débito', 'Nota de Débito', 'FINANCEIRO', null, 0, 1, 'Documento de cobrança de reembolso ou débito financeiro.'],
      ['Recibo', 'Recibo de Pagamento / RPA', 'COMERCIAL', null, 0, 1, 'Recibo simples ou Recibo de Pagamento Autônomo.'],
      ['Romaneio', 'Romaneio de Entrega / Carga', 'COMERCIAL', null, 0, 1, 'Documento de conferência física de recebimento ou expedição.'],
      ['Contrato', 'Contrato / Pedido Formal', 'COMERCIAL', null, 0, 1, 'Documento contratual de prestação contínua ou compra.'],
      ['Outros', 'Outros Documentos', 'OUTRO', null, 0, 0, 'Outros tipos de documentos não classificados acima.'],
    ];
    for (const [siglaDoc, nomeDoc, catDoc, modDoc, exigeChave, exigeNum, descDoc] of docsPadrao) {
      const codRes = await run('INSERT INTO tipos_documento_codigos (reservado_em) VALUES (?)', [agoraDoc]);
      await run(
        `INSERT INTO tipos_documento
         (id, codigo, sigla, sigla_normalizada, nome, categoria, modelo_fiscal, exige_chave_acesso, exige_numero, descricao, status, criado_em, atualizado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ATIVO', ?, ?)`,
        [
          crypto.randomUUID(),
          codRes.lastID,
          siglaDoc,
          siglaDoc.normalize('NFC').toLocaleLowerCase('pt-BR'),
          nomeDoc,
          catDoc,
          modDoc,
          exigeChave,
          exigeNum,
          descDoc,
          agoraDoc,
          agoraDoc,
        ]
      );
    }
  }

  await run(`CREATE TABLE IF NOT EXISTS estoque_parametros (
    id TEXT PRIMARY KEY,
    produto_id TEXT NOT NULL,
    deposito_id TEXT NOT NULL,
    estoque_minimo_micros INTEGER NOT NULL DEFAULT 0 CHECK (estoque_minimo_micros >= 0),
    ponto_reposicao_micros INTEGER NOT NULL DEFAULT 0 CHECK (ponto_reposicao_micros >= 0),
    estoque_maximo_micros INTEGER CHECK (estoque_maximo_micros IS NULL OR estoque_maximo_micros >= 0),
    status TEXT NOT NULL DEFAULT 'ATIVO' CHECK (status IN ('ATIVO', 'INATIVO')),
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL,
    FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT,
    FOREIGN KEY (deposito_id) REFERENCES depositos(id) ON DELETE RESTRICT,
    UNIQUE (produto_id, deposito_id)
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_estoque_parametros_deposito ON estoque_parametros(deposito_id, status)');

  await run(`CREATE TABLE IF NOT EXISTS estoque_inventarios_codigos (
    codigo INTEGER PRIMARY KEY AUTOINCREMENT,
    reservado_em TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS estoque_inventarios (
    id TEXT PRIMARY KEY,
    codigo INTEGER NOT NULL UNIQUE,
    deposito_id TEXT,
    status TEXT NOT NULL DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'CONCLUIDO', 'CANCELADO')),
    contagem_cega INTEGER NOT NULL DEFAULT 0 CHECK (contagem_cega IN (0, 1)),
    observacoes TEXT,
    motivo_ajuste TEXT,
    usuario_abertura_id TEXT,
    usuario_abertura_nome TEXT,
    usuario_conclusao_id TEXT,
    usuario_conclusao_nome TEXT,
    operacao_conclusao_id TEXT UNIQUE,
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL,
    concluido_em TEXT,
    FOREIGN KEY (codigo) REFERENCES estoque_inventarios_codigos(codigo) ON DELETE RESTRICT,
    FOREIGN KEY (deposito_id) REFERENCES depositos(id) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_estoque_inventarios_status_data ON estoque_inventarios(status, criado_em DESC)');
  await run(`CREATE TABLE IF NOT EXISTS estoque_inventarios_itens (
    id TEXT PRIMARY KEY,
    inventario_id TEXT NOT NULL,
    produto_id TEXT NOT NULL,
    unidade_medida TEXT NOT NULL,
    saldo_sistema_micros INTEGER NOT NULL DEFAULT 0,
    quantidade_contada_micros INTEGER,
    saldo_movimentado_durante_micros INTEGER NOT NULL DEFAULT 0,
    diferenca_micros INTEGER NOT NULL DEFAULT 0,
    movimentacao_id TEXT,
    observacao TEXT,
    atualizado_em TEXT NOT NULL,
    FOREIGN KEY (inventario_id) REFERENCES estoque_inventarios(id) ON DELETE RESTRICT,
    FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT,
    UNIQUE (inventario_id, produto_id)
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_estoque_inventarios_itens_inv ON estoque_inventarios_itens(inventario_id)');
  const colsInv = new Set((await all('PRAGMA table_info(estoque_inventarios)')).map((c) => c.name));
  if (!colsInv.has('data_abertura')) {
    await run('ALTER TABLE estoque_inventarios ADD COLUMN data_abertura TEXT');
  }
  if (!colsInv.has('operacao_id')) {
    await run('ALTER TABLE estoque_inventarios ADD COLUMN operacao_id TEXT');
  }
  await run('CREATE UNIQUE INDEX IF NOT EXISTS ux_estoque_inventarios_operacao_id ON estoque_inventarios(operacao_id) WHERE operacao_id IS NOT NULL');
  const colsInvItens = new Set((await all('PRAGMA table_info(estoque_inventarios_itens)')).map((c) => c.name));
  if (!colsInvItens.has('contado_em')) {
    await run('ALTER TABLE estoque_inventarios_itens ADD COLUMN contado_em TEXT');
  }
  if (!colsInvItens.has('nao_contado')) {
    await run('ALTER TABLE estoque_inventarios_itens ADD COLUMN nao_contado INTEGER NOT NULL DEFAULT 0');
  }
  if (!colsInvItens.has('contagem1_micros')) {
    await run('ALTER TABLE estoque_inventarios_itens ADD COLUMN contagem1_micros REAL');
  }
  if (!colsInvItens.has('contagem2_micros')) {
    await run('ALTER TABLE estoque_inventarios_itens ADD COLUMN contagem2_micros REAL');
  }
  if (!colsInvItens.has('contagem3_micros')) {
    await run('ALTER TABLE estoque_inventarios_itens ADD COLUMN contagem3_micros REAL');
  }
  if (!colsInvItens.has('quantidade_inventariada_micros')) {
    await run('ALTER TABLE estoque_inventarios_itens ADD COLUMN quantidade_inventariada_micros REAL');
  }
  if (!colsInvItens.has('tem_divergencia_contagens')) {
    await run('ALTER TABLE estoque_inventarios_itens ADD COLUMN tem_divergencia_contagens INTEGER NOT NULL DEFAULT 0');
  }
  await run(`CREATE TRIGGER IF NOT EXISTS trg_estoque_inventarios_bloquear_alteracao
    BEFORE UPDATE ON estoque_inventarios BEGIN
      SELECT RAISE(ABORT, 'Inventários salvos são imutáveis.');
    END`);
  await run(`CREATE TRIGGER IF NOT EXISTS trg_estoque_inventarios_itens_bloquear_alteracao
    BEFORE UPDATE ON estoque_inventarios_itens BEGIN
      SELECT RAISE(ABORT, 'Itens de inventários salvos são imutáveis.');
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

  const colunasFornecedores = await all('PRAGMA table_info(fornecedores)');
  if (!colunasFornecedores.some((coluna) => coluna.name === 'ativo')) {
    await run('ALTER TABLE fornecedores ADD COLUMN ativo INTEGER NOT NULL DEFAULT 1 CHECK (ativo IN (0, 1))');
  }

  await run(`CREATE TABLE IF NOT EXISTS centros_custo_codigos (
    codigo INTEGER PRIMARY KEY AUTOINCREMENT, reservado_em TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS centros_custo (
    id TEXT PRIMARY KEY, codigo INTEGER NOT NULL UNIQUE, nome TEXT NOT NULL,
    nome_normalizado TEXT NOT NULL UNIQUE, descricao TEXT,
    status TEXT NOT NULL DEFAULT 'ATIVO' CHECK (status IN ('ATIVO','INATIVO')),
    criado_por TEXT, criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL,
    FOREIGN KEY (codigo) REFERENCES centros_custo_codigos(codigo) ON DELETE RESTRICT
  )`);
  const colunasCentrosCusto = new Set((await all('PRAGMA table_info(centros_custo)')).map((c) => c.name));
  for (const [coluna, tipo] of Object.entries({ departamento: 'TEXT', responsavel: 'TEXT', centro_custo_pai_id: 'TEXT', observacoes: 'TEXT' })) {
    if (!colunasCentrosCusto.has(coluna)) await run(`ALTER TABLE centros_custo ADD COLUMN ${coluna} ${tipo}`);
  }
  await run('CREATE INDEX IF NOT EXISTS idx_centros_custo_status_nome ON centros_custo(status,nome COLLATE NOCASE)');
  await run('CREATE INDEX IF NOT EXISTS idx_centros_custo_pai ON centros_custo(centro_custo_pai_id)');
  await run(`CREATE TRIGGER IF NOT EXISTS trg_centros_custo_pai_insert BEFORE INSERT ON centros_custo
    WHEN NEW.centro_custo_pai_id IS NOT NULL AND (NEW.centro_custo_pai_id=NEW.id OR NOT EXISTS (SELECT 1 FROM centros_custo WHERE id=NEW.centro_custo_pai_id))
    BEGIN SELECT RAISE(ABORT,'Centro de custo superior inválido.'); END`);
  await run(`CREATE TRIGGER IF NOT EXISTS trg_centros_custo_pai_update BEFORE UPDATE OF centro_custo_pai_id ON centros_custo
    WHEN NEW.centro_custo_pai_id IS NOT NULL AND (NEW.centro_custo_pai_id=NEW.id OR NOT EXISTS (SELECT 1 FROM centros_custo WHERE id=NEW.centro_custo_pai_id))
    BEGIN SELECT RAISE(ABORT,'Centro de custo superior inválido.'); END`);
  await run(`CREATE TABLE IF NOT EXISTS condicoes_pagamento_codigos (
    codigo INTEGER PRIMARY KEY AUTOINCREMENT, reservado_em TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS condicoes_pagamento (
    id TEXT PRIMARY KEY, codigo INTEGER NOT NULL UNIQUE, nome TEXT NOT NULL, nome_normalizado TEXT NOT NULL UNIQUE,
    descricao TEXT, tipo TEXT NOT NULL CHECK (tipo IN ('AVISTA','PRAZO')), quantidade_parcelas INTEGER NOT NULL CHECK (quantidade_parcelas >= 1),
    intervalo_dias INTEGER NOT NULL DEFAULT 0 CHECK (intervalo_dias >= 0), primeiro_vencimento_dias INTEGER NOT NULL DEFAULT 0 CHECK (primeiro_vencimento_dias >= 0),
    vencimentos_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'ATIVA' CHECK (status IN ('ATIVA','INATIVA')),
    observacoes TEXT, criado_por TEXT, criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL,
    FOREIGN KEY (codigo) REFERENCES condicoes_pagamento_codigos(codigo) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_condicoes_pagamento_status_nome ON condicoes_pagamento(status,nome COLLATE NOCASE)');
  await run(`CREATE TABLE IF NOT EXISTS categorias_despesa (
    id TEXT PRIMARY KEY, nome TEXT NOT NULL, nome_normalizado TEXT NOT NULL UNIQUE,
    centro_custo_id TEXT,
    status TEXT NOT NULL DEFAULT 'ATIVA' CHECK (status IN ('ATIVA','INATIVA')),
    criado_por TEXT, criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL
  )`);
  const colsCatProd = new Set((await all('PRAGMA table_info(categorias_produtos)')).map((c) => c.name));
  if (!colsCatProd.has('centro_custo_id')) {
    await run('ALTER TABLE categorias_produtos ADD COLUMN centro_custo_id TEXT');
  }
  const colsCatDesp = new Set((await all('PRAGMA table_info(categorias_despesa)')).map((c) => c.name));
  if (!colsCatDesp.has('centro_custo_id')) {
    await run('ALTER TABLE categorias_despesa ADD COLUMN centro_custo_id TEXT');
  }

  await run(`CREATE TABLE IF NOT EXISTS solicitacoes_compra_codigos (
    codigo INTEGER PRIMARY KEY AUTOINCREMENT, reservado_em TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS solicitacoes_compra (
    id TEXT PRIMARY KEY, codigo INTEGER UNIQUE, operacao_id TEXT UNIQUE, centro_custo_id TEXT NOT NULL,
    solicitante_id TEXT NOT NULL, solicitante_nome TEXT NOT NULL,
    justificativa TEXT NOT NULL, prioridade TEXT NOT NULL CHECK (prioridade IN ('NORMAL','ALTA','URGENTE')),
    observacoes TEXT, status TEXT NOT NULL CHECK (status IN ('RASCUNHO','ABERTA','EM_COMPRA','ATENDIDA','CANCELADA')),
    criado_em TEXT NOT NULL, finalizada_em TEXT, atualizado_em TEXT NOT NULL,
    FOREIGN KEY (codigo) REFERENCES solicitacoes_compra_codigos(codigo) ON DELETE RESTRICT,
    FOREIGN KEY (centro_custo_id) REFERENCES centros_custo(id) ON DELETE RESTRICT
  )`);
  await run(`CREATE TABLE IF NOT EXISTS solicitacoes_compra_itens (
    id TEXT PRIMARY KEY, solicitacao_id TEXT NOT NULL, produto_id TEXT NOT NULL,
    codigo_produto TEXT NOT NULL, nome_produto TEXT NOT NULL, unidade_medida TEXT NOT NULL,
    quantidade_micros INTEGER NOT NULL CHECK (quantidade_micros > 0), observacoes TEXT,
    criado_em TEXT NOT NULL,
    FOREIGN KEY (solicitacao_id) REFERENCES solicitacoes_compra(id) ON DELETE RESTRICT,
    FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_solicitacoes_compra_status_data ON solicitacoes_compra(status,criado_em DESC)');
  await run('CREATE INDEX IF NOT EXISTS idx_solicitacoes_compra_itens_solicitacao ON solicitacoes_compra_itens(solicitacao_id)');

  await run(`CREATE TABLE IF NOT EXISTS ordens_compra_codigos (
    codigo INTEGER PRIMARY KEY AUTOINCREMENT, reservado_em TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS ordens_compra (
    id TEXT PRIMARY KEY, codigo INTEGER UNIQUE, operacao_id TEXT UNIQUE, origem TEXT NOT NULL CHECK (origem IN ('SOLICITACAO','DIRETA')),
    solicitacao_id TEXT, fornecedor_id TEXT NOT NULL, centro_custo_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('RASCUNHO','CONFIRMADA','PARCIALMENTE_RECEBIDA','RECEBIDA','CANCELADA')),
    condicao_pagamento TEXT, condicao_pagamento_id TEXT, condicao_pagamento_vencimentos_json TEXT NOT NULL DEFAULT '[0]',
    previsao_entrega TEXT, observacoes TEXT,
    frete_centavos INTEGER NOT NULL DEFAULT 0 CHECK (frete_centavos >= 0), outras_despesas_centavos INTEGER NOT NULL DEFAULT 0 CHECK (outras_despesas_centavos >= 0),
    subtotal_centavos INTEGER NOT NULL DEFAULT 0, desconto_centavos INTEGER NOT NULL DEFAULT 0, total_centavos INTEGER NOT NULL DEFAULT 0,
    criado_por TEXT NOT NULL, criado_por_nome TEXT NOT NULL, criado_em TEXT NOT NULL,
    confirmado_por TEXT, confirmado_por_nome TEXT, confirmado_em TEXT,
    permissao_criacao TEXT NOT NULL, justificativa_excedente TEXT,
    FOREIGN KEY (codigo) REFERENCES ordens_compra_codigos(codigo) ON DELETE RESTRICT,
    FOREIGN KEY (solicitacao_id) REFERENCES solicitacoes_compra(id) ON DELETE RESTRICT,
    FOREIGN KEY (fornecedor_id) REFERENCES fornecedores(id) ON DELETE RESTRICT,
    FOREIGN KEY (centro_custo_id) REFERENCES centros_custo(id) ON DELETE RESTRICT,
    FOREIGN KEY (condicao_pagamento_id) REFERENCES condicoes_pagamento(id) ON DELETE RESTRICT,
    CHECK ((origem='SOLICITACAO' AND solicitacao_id IS NOT NULL) OR (origem='DIRETA' AND solicitacao_id IS NULL))
  )`);
  const colunasOrdensCompra = new Set((await all('PRAGMA table_info(ordens_compra)')).map((c) => c.name));
  if (!colunasOrdensCompra.has('condicao_pagamento_id')) await run('ALTER TABLE ordens_compra ADD COLUMN condicao_pagamento_id TEXT');
  if (!colunasOrdensCompra.has('condicao_pagamento_vencimentos_json')) await run("ALTER TABLE ordens_compra ADD COLUMN condicao_pagamento_vencimentos_json TEXT NOT NULL DEFAULT '[0]'");
  await run(`CREATE TABLE IF NOT EXISTS ordens_compra_itens (
    id TEXT PRIMARY KEY, ordem_id TEXT NOT NULL, solicitacao_item_id TEXT, produto_id TEXT NOT NULL,
    codigo_produto TEXT NOT NULL, nome_produto TEXT NOT NULL, unidade_medida TEXT NOT NULL,
    quantidade_micros INTEGER NOT NULL CHECK (quantidade_micros > 0), quantidade_recebida_micros INTEGER NOT NULL DEFAULT 0 CHECK (quantidade_recebida_micros >= 0),
    valor_unitario_centavos INTEGER NOT NULL CHECK (valor_unitario_centavos >= 0), desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
    total_centavos INTEGER NOT NULL CHECK (total_centavos >= 0), justificativa_excedente TEXT, observacoes TEXT,
    criado_em TEXT NOT NULL,
    FOREIGN KEY (ordem_id) REFERENCES ordens_compra(id) ON DELETE RESTRICT,
    FOREIGN KEY (solicitacao_item_id) REFERENCES solicitacoes_compra_itens(id) ON DELETE RESTRICT,
    FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_ordens_compra_status_data ON ordens_compra(status,criado_em DESC)');
  await run('CREATE INDEX IF NOT EXISTS idx_ordens_compra_origem ON ordens_compra(origem)');
  await run('CREATE INDEX IF NOT EXISTS idx_ordens_compra_itens_ordem ON ordens_compra_itens(ordem_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_ordens_compra_itens_solicitacao ON ordens_compra_itens(solicitacao_item_id)');
  await run(`CREATE TABLE IF NOT EXISTS compras_historico (
    id TEXT PRIMARY KEY, entidade TEXT NOT NULL, entidade_id TEXT NOT NULL, evento TEXT NOT NULL,
    dados_json TEXT, usuario_id TEXT, usuario_nome TEXT, permissao_utilizada TEXT, criado_em TEXT NOT NULL
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_compras_historico_entidade_data ON compras_historico(entidade,entidade_id,criado_em DESC)');
  await run(`CREATE TABLE IF NOT EXISTS recebimentos_compra (
    id TEXT PRIMARY KEY, ordem_id TEXT NOT NULL, operacao_id TEXT NOT NULL UNIQUE,
    documento_tipo TEXT, documento_numero TEXT, data_emissao_nf TEXT, observacoes TEXT,
    recebido_por TEXT NOT NULL, recebido_por_nome TEXT NOT NULL, recebido_em TEXT NOT NULL,
    estornado_em TEXT, estornado_por TEXT, estornado_por_nome TEXT, estorno_justificativa TEXT,
    FOREIGN KEY (ordem_id) REFERENCES ordens_compra(id) ON DELETE RESTRICT
  )`);
  const colunasRecebimentos = new Set((await all('PRAGMA table_info(recebimentos_compra)')).map((c) => c.name));
  if (!colunasRecebimentos.has('data_emissao_nf')) await run('ALTER TABLE recebimentos_compra ADD COLUMN data_emissao_nf TEXT');
  if (!colunasRecebimentos.has('estornado_em')) await run('ALTER TABLE recebimentos_compra ADD COLUMN estornado_em TEXT');
  if (!colunasRecebimentos.has('estornado_por')) await run('ALTER TABLE recebimentos_compra ADD COLUMN estornado_por TEXT');
  if (!colunasRecebimentos.has('estornado_por_nome')) await run('ALTER TABLE recebimentos_compra ADD COLUMN estornado_por_nome TEXT');
  if (!colunasRecebimentos.has('estorno_justificativa')) await run('ALTER TABLE recebimentos_compra ADD COLUMN estorno_justificativa TEXT');
  if (!colunasRecebimentos.has('deposito_id')) await run('ALTER TABLE recebimentos_compra ADD COLUMN deposito_id TEXT');
  await run(`CREATE TABLE IF NOT EXISTS recebimentos_compra_itens (
    id TEXT PRIMARY KEY, recebimento_id TEXT NOT NULL, ordem_item_id TEXT NOT NULL,
    produto_id TEXT NOT NULL, quantidade_micros INTEGER NOT NULL CHECK (quantidade_micros > 0),
    unidade_medida TEXT NOT NULL, operacao_estoque_id TEXT NOT NULL UNIQUE,
    FOREIGN KEY (recebimento_id) REFERENCES recebimentos_compra(id) ON DELETE RESTRICT,
    FOREIGN KEY (ordem_item_id) REFERENCES ordens_compra_itens(id) ON DELETE RESTRICT,
    FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE RESTRICT
  )`);

  await run(`CREATE TABLE IF NOT EXISTS contas_pagar_codigos (
    codigo INTEGER PRIMARY KEY AUTOINCREMENT, reservado_em TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS contas_pagar (
    id TEXT PRIMARY KEY, codigo INTEGER NOT NULL UNIQUE, operacao_id TEXT NOT NULL UNIQUE, payload_hash TEXT NOT NULL, fornecedor_id TEXT, favorecido TEXT,
    descricao TEXT NOT NULL, categoria_id TEXT, centro_custo_id TEXT,
    origem TEXT NOT NULL CHECK (origem IN ('MANUAL','ORDEM_DE_COMPRA','OUTRA_ORIGEM')),
    ordem_compra_id TEXT, recebimento_id TEXT UNIQUE, documento_origem TEXT, documento_numero TEXT,
    data_emissao TEXT, data_competencia TEXT, data_lancamento TEXT NOT NULL,
    valor_original_centavos INTEGER NOT NULL CHECK (valor_original_centavos >= 0),
    desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0),
    acrescimos_centavos INTEGER NOT NULL DEFAULT 0 CHECK (acrescimos_centavos >= 0),
    valor_reconhecido_centavos INTEGER NOT NULL CHECK (valor_reconhecido_centavos >= 0),
    observacoes TEXT, status TEXT NOT NULL DEFAULT 'EM_ABERTO' CHECK (status IN ('EM_ABERTO','PARCIALMENTE_PAGO','PAGO','CANCELADO')),
    cancelamento_justificativa TEXT, criado_por TEXT NOT NULL, criado_por_nome TEXT NOT NULL,
    criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL,
    FOREIGN KEY (codigo) REFERENCES contas_pagar_codigos(codigo) ON DELETE RESTRICT,
    FOREIGN KEY (fornecedor_id) REFERENCES fornecedores(id) ON DELETE RESTRICT,
    FOREIGN KEY (categoria_id) REFERENCES categorias_despesa(id) ON DELETE RESTRICT,
    FOREIGN KEY (centro_custo_id) REFERENCES centros_custo(id) ON DELETE RESTRICT,
    FOREIGN KEY (ordem_compra_id) REFERENCES ordens_compra(id) ON DELETE RESTRICT,
    FOREIGN KEY (recebimento_id) REFERENCES recebimentos_compra(id) ON DELETE RESTRICT
  )`);
  const colunasContasPagar = new Set((await all('PRAGMA table_info(contas_pagar)')).map((c) => c.name));
  if (!colunasContasPagar.has('recebimento_id')) await run('ALTER TABLE contas_pagar ADD COLUMN recebimento_id TEXT');
  if (!colunasContasPagar.has('situacao_conferencia')) await run("ALTER TABLE contas_pagar ADD COLUMN situacao_conferencia TEXT NOT NULL DEFAULT 'CONFERIDO'");
  if (!colunasContasPagar.has('conferido_por')) await run('ALTER TABLE contas_pagar ADD COLUMN conferido_por TEXT');
  if (!colunasContasPagar.has('conferido_por_nome')) await run('ALTER TABLE contas_pagar ADD COLUMN conferido_por_nome TEXT');
  if (!colunasContasPagar.has('conferido_em')) await run('ALTER TABLE contas_pagar ADD COLUMN conferido_em TEXT');
  if (!colunasContasPagar.has('conferencia_observacao')) await run('ALTER TABLE contas_pagar ADD COLUMN conferencia_observacao TEXT');
  if (!colunasContasPagar.has('condicao_pagamento_id')) await run('ALTER TABLE contas_pagar ADD COLUMN condicao_pagamento_id TEXT');
  await run(`CREATE TABLE IF NOT EXISTS contas_pagar_recebimentos (
    id TEXT PRIMARY KEY,
    conta_id TEXT NOT NULL,
    recebimento_id TEXT NOT NULL UNIQUE,
    criado_em TEXT NOT NULL,
    FOREIGN KEY (conta_id) REFERENCES contas_pagar(id) ON DELETE RESTRICT,
    FOREIGN KEY (recebimento_id) REFERENCES recebimentos_compra(id) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_contas_pagar_recebimentos_conta ON contas_pagar_recebimentos(conta_id)');
  await run(`INSERT OR IGNORE INTO contas_pagar_recebimentos (id, conta_id, recebimento_id, criado_em)
    SELECT id || '-rec', id, recebimento_id, criado_em FROM contas_pagar WHERE recebimento_id IS NOT NULL`);
  await run('CREATE UNIQUE INDEX IF NOT EXISTS ux_contas_pagar_recebimento ON contas_pagar(recebimento_id) WHERE recebimento_id IS NOT NULL');
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS ux_contas_pagar_doc_fornecedor
    ON contas_pagar(fornecedor_id,documento_numero) WHERE fornecedor_id IS NOT NULL AND documento_numero IS NOT NULL AND documento_numero<>''`);
  await run('CREATE UNIQUE INDEX IF NOT EXISTS ux_contas_pagar_ordem_documento ON contas_pagar(ordem_compra_id,documento_numero) WHERE ordem_compra_id IS NOT NULL AND documento_numero IS NOT NULL AND documento_numero<>\'\'');
  await run('CREATE INDEX IF NOT EXISTS idx_contas_pagar_status_lancamento ON contas_pagar(status,data_lancamento DESC)');
  await run('CREATE INDEX IF NOT EXISTS idx_contas_pagar_fornecedor ON contas_pagar(fornecedor_id)');
  await run(`CREATE TABLE IF NOT EXISTS contas_pagar_parcelas (
    id TEXT PRIMARY KEY, conta_id TEXT NOT NULL, numero INTEGER NOT NULL, total_parcelas INTEGER NOT NULL,
    vencimento TEXT NOT NULL, valor_original_centavos INTEGER NOT NULL CHECK (valor_original_centavos >= 0),
    juros_centavos INTEGER NOT NULL DEFAULT 0 CHECK (juros_centavos >= 0), multa_centavos INTEGER NOT NULL DEFAULT 0 CHECK (multa_centavos >= 0),
    desconto_centavos INTEGER NOT NULL DEFAULT 0 CHECK (desconto_centavos >= 0), status TEXT NOT NULL DEFAULT 'EM_ABERTO' CHECK (status IN ('EM_ABERTO','PARCIALMENTE_PAGO','PAGO','CANCELADO')),
    criado_em TEXT NOT NULL, UNIQUE(conta_id,numero),
    FOREIGN KEY (conta_id) REFERENCES contas_pagar(id) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_contas_pagar_parcelas_vencimento ON contas_pagar_parcelas(vencimento,status)');
  await run(`CREATE TABLE IF NOT EXISTS contas_pagar_pagamentos (
    id TEXT PRIMARY KEY, parcela_id TEXT NOT NULL, tipo TEXT NOT NULL CHECK (tipo IN ('PAGAMENTO','ESTORNO')),
    pagamento_original_id TEXT, operacao_id TEXT NOT NULL UNIQUE,
    payload_hash TEXT NOT NULL,
    data_pagamento TEXT NOT NULL, valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
    forma_pagamento TEXT NOT NULL, conta_bancaria_id TEXT, documento TEXT, juros_centavos INTEGER NOT NULL DEFAULT 0,
    multa_centavos INTEGER NOT NULL DEFAULT 0, desconto_centavos INTEGER NOT NULL DEFAULT 0, observacoes TEXT,
    usuario_id TEXT NOT NULL, usuario_nome TEXT NOT NULL, criado_em TEXT NOT NULL,
    FOREIGN KEY (parcela_id) REFERENCES contas_pagar_parcelas(id) ON DELETE RESTRICT,
    FOREIGN KEY (pagamento_original_id) REFERENCES contas_pagar_pagamentos(id) ON DELETE RESTRICT
  )`);
  await run('CREATE UNIQUE INDEX IF NOT EXISTS ux_contas_pagar_estorno_unico ON contas_pagar_pagamentos(pagamento_original_id) WHERE tipo="ESTORNO"');
  await run('CREATE INDEX IF NOT EXISTS idx_contas_pagar_pagamentos_parcela ON contas_pagar_pagamentos(parcela_id,criado_em)');
  await run(`CREATE TABLE IF NOT EXISTS contas_pagar_itens (
    id TEXT PRIMARY KEY,
    conta_id TEXT NOT NULL,
    recebimento_id TEXT,
    recebimento_item_id TEXT,
    produto_id TEXT,
    descricao_item TEXT NOT NULL,
    quantidade_micros INTEGER NOT NULL DEFAULT 0,
    unidade_medida TEXT,
    valor_unitario_centavos INTEGER NOT NULL DEFAULT 0,
    subtotal_centavos INTEGER NOT NULL DEFAULT 0,
    categoria_produto_id TEXT,
    centro_custo_id TEXT,
    tipo_fluxo TEXT NOT NULL DEFAULT 'DEBITO' CHECK (tipo_fluxo IN ('CREDITO', 'DEBITO')),
    grupo_caixa_id TEXT,
    criado_em TEXT NOT NULL,
    FOREIGN KEY (conta_id) REFERENCES contas_pagar(id) ON DELETE RESTRICT,
    FOREIGN KEY (centro_custo_id) REFERENCES centros_custo(id) ON DELETE RESTRICT,
    FOREIGN KEY (grupo_caixa_id) REFERENCES grupos_caixa(id) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_contas_pagar_itens_conta ON contas_pagar_itens(conta_id)');

  await run(`CREATE TABLE IF NOT EXISTS contas_pagar_historico (
    id TEXT PRIMARY KEY, conta_id TEXT NOT NULL, evento TEXT NOT NULL, registro_tipo TEXT NOT NULL,
    registro_id TEXT, dados_anteriores TEXT, dados_novos TEXT, justificativa TEXT,
    usuario_id TEXT NOT NULL, usuario_nome TEXT NOT NULL, criado_em TEXT NOT NULL,
    FOREIGN KEY (conta_id) REFERENCES contas_pagar(id) ON DELETE RESTRICT
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_contas_pagar_historico_conta_data ON contas_pagar_historico(conta_id,criado_em DESC)');
  await run(`CREATE TRIGGER IF NOT EXISTS trg_contas_pagar_pagamentos_sem_update BEFORE UPDATE ON contas_pagar_pagamentos BEGIN SELECT RAISE(ABORT,'Registros de pagamentos são imutáveis.'); END`);
  await run(`CREATE TRIGGER IF NOT EXISTS trg_contas_pagar_pagamentos_sem_delete BEFORE DELETE ON contas_pagar_pagamentos BEGIN SELECT RAISE(ABORT,'Registros de pagamentos não podem ser excluídos.'); END`);
  await run(`CREATE TRIGGER IF NOT EXISTS trg_contas_pagar_historico_sem_update BEFORE UPDATE ON contas_pagar_historico BEGIN SELECT RAISE(ABORT,'Histórico financeiro é imutável.'); END`);
  await run(`CREATE TRIGGER IF NOT EXISTS trg_contas_pagar_historico_sem_delete BEFORE DELETE ON contas_pagar_historico BEGIN SELECT RAISE(ABORT,'Histórico financeiro não pode ser excluído.'); END`);

  const existentesUsoDocs = await all(
    `SELECT DISTINCT TRIM(documento_origem) AS sigla FROM contas_pagar WHERE TRIM(COALESCE(documento_origem, '')) <> ''
     UNION
     SELECT DISTINCT TRIM(documento_tipo) AS sigla FROM recebimentos_compra WHERE TRIM(COALESCE(documento_tipo, '')) <> ''`
  );
  if (existentesUsoDocs.length) {
    const agoraDocImport = new Date().toISOString();
    for (const row of existentesUsoDocs) {
      const s = String(row?.sigla || '').trim();
      if (!s) continue;
      const norm = s.normalize('NFC').toLocaleLowerCase('pt-BR');
      const ja = await get('SELECT id FROM tipos_documento WHERE sigla_normalizada=?', [norm]);
      if (!ja) {
        const codRes = await run('INSERT INTO tipos_documento_codigos (reservado_em) VALUES (?)', [agoraDocImport]);
        await run(
          `INSERT INTO tipos_documento
           (id, codigo, sigla, sigla_normalizada, nome, categoria, modelo_fiscal, exige_chave_acesso, exige_numero, descricao, status, criado_em, atualizado_em)
           VALUES (?, ?, ?, ?, ?, 'OUTRO', NULL, 0, 1, 'Importado de lançamentos existentes.', 'ATIVO', ?, ?)`,
          [crypto.randomUUID(), codRes.lastID, s, norm, s, agoraDocImport, agoraDocImport]
        );
      }
    }
  }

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
      compras_solicitacao_criar INTEGER NOT NULL DEFAULT 0,
      compras_ordem_criar INTEGER NOT NULL DEFAULT 0,
      compras_ordem_criar_sem_solicitacao INTEGER NOT NULL DEFAULT 0,
      cadastros_grupos_caixa_acessar INTEGER NOT NULL DEFAULT 0,
      cadastros_contas_acessar INTEGER NOT NULL DEFAULT 0,
      cadastros_fornecedores_acessar INTEGER NOT NULL DEFAULT 0,
      cadastros_produtos_acessar INTEGER NOT NULL DEFAULT 0,
      cadastros_categorias_produtos_acessar INTEGER NOT NULL DEFAULT 0,
      cadastros_centros_custo_acessar INTEGER NOT NULL DEFAULT 0,
      cadastros_condicoes_pagamento_acessar INTEGER NOT NULL DEFAULT 0,
      financeiro_contas_pagar_visualizar INTEGER NOT NULL DEFAULT 0,
      financeiro_contas_pagar_criar INTEGER NOT NULL DEFAULT 0,
      financeiro_contas_pagar_editar INTEGER NOT NULL DEFAULT 0,
      financeiro_contas_pagar_pagar INTEGER NOT NULL DEFAULT 0,
      financeiro_contas_pagar_estornar INTEGER NOT NULL DEFAULT 0,
      financeiro_contas_pagar_cancelar INTEGER NOT NULL DEFAULT 0,
      financeiro_contas_pagar_relatorios INTEGER NOT NULL DEFAULT 0,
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
  const permissoesAdicionais = {
    compras_solicitacao_criar: 'INTEGER NOT NULL DEFAULT 0',
    compras_ordem_criar: 'INTEGER NOT NULL DEFAULT 0',
    compras_ordem_criar_sem_solicitacao: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_grupos_caixa_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_contas_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_fornecedores_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_produtos_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_categorias_produtos_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_centros_custo_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_condicoes_pagamento_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_depositos_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_motivos_estoque_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_parametros_estoque_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_tipos_documento_acessar: 'INTEGER NOT NULL DEFAULT 0',
    cadastros_categorias_despesa_acessar: 'INTEGER NOT NULL DEFAULT 0',
    dashboard_estoque_visualizar: 'INTEGER NOT NULL DEFAULT 0',
    dashboard_compras_visualizar: 'INTEGER NOT NULL DEFAULT 0',
    dashboard_financeiro_visualizar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_posicao_visualizar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_movimentacao_registrar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_movimentacao_consultar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_entrada_registrar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_saida_registrar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_ajuste_registrar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_transferencia_registrar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_inventario_gerenciar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_inventario_visualizar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_inventario_realizar: 'INTEGER NOT NULL DEFAULT 0',
    estoque_inventario_excluir: 'INTEGER NOT NULL DEFAULT 0',
    estoque_relatorios_visualizar: 'INTEGER NOT NULL DEFAULT 0',
    financeiro_contas_pagar_visualizar: 'INTEGER NOT NULL DEFAULT 0',
    financeiro_contas_pagar_criar: 'INTEGER NOT NULL DEFAULT 0',
    financeiro_contas_pagar_editar: 'INTEGER NOT NULL DEFAULT 0',
    financeiro_contas_pagar_pagar: 'INTEGER NOT NULL DEFAULT 0',
    financeiro_contas_pagar_estornar: 'INTEGER NOT NULL DEFAULT 0',
    financeiro_contas_pagar_cancelar: 'INTEGER NOT NULL DEFAULT 0',
    financeiro_contas_pagar_relatorios: 'INTEGER NOT NULL DEFAULT 0',
    financeiro_contas_pagar_conferir: 'INTEGER NOT NULL DEFAULT 0',
    financeiro_contas_pagar_exportar: 'INTEGER NOT NULL DEFAULT 0',
  };
  for (const [coluna, tipo] of Object.entries(permissoesAdicionais)) {
    if (!nomesColunasUsuarios.has(coluna)) {
      await run(`ALTER TABLE usuarios ADD COLUMN ${coluna} ${tipo}`);
      nomesColunasUsuarios.add(coluna);
    }
  }
  const novasPermissoesCadastro = [
    'cadastros_grupos_caixa_acessar','cadastros_contas_acessar','cadastros_fornecedores_acessar',
    'cadastros_produtos_acessar','cadastros_categorias_produtos_acessar',
  ];
  if (novasPermissoesCadastro.some((coluna) => !colunasUsuarios.some((c) => c.name === coluna))) {
    for (const coluna of novasPermissoesCadastro) {
      await run(`UPDATE usuarios SET ${coluna}=1 WHERE flag_cadastros=1`);
    }
    await run('UPDATE usuarios SET flag_cadastros=0 WHERE perfil NOT IN (\'ADMIN\',\'PROPRIETARIO\')');
  }
  if (!colunasUsuarios.some((c) => c.name === 'estoque_entrada_registrar')) {
    await run(`UPDATE usuarios SET
      estoque_entrada_registrar=1,
      estoque_saida_registrar=1,
      estoque_ajuste_registrar=1,
      estoque_transferencia_registrar=1
      WHERE estoque_movimentacao_registrar=1`);
  }
  if (!colunasUsuarios.some((c) => c.name === 'estoque_inventario_visualizar')) {
    await run(`UPDATE usuarios SET
      estoque_inventario_visualizar=1,
      estoque_inventario_realizar=1,
      estoque_inventario_excluir=1
      WHERE estoque_inventario_gerenciar=1`);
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
