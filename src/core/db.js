import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  abrirConexao,
  run,
  get,
  all,
  withTransaction,
  closeDb,
  dbPath,
  dbDir,
  configurarPragmasConexao,
  garantirJournalModeWal,
  usaTurso,
} from './db/conexao.js';
import {
  executarMigracoes,
  listarMigracoesAplicadas,
  verificarMigracoesPendentes,
} from './db/migrator.js';
import { verificarIntegridadeBanco, gerarBackupBanco, obterEstatisticasBanco } from './db/backup.js';
import { migracao001SchemaBaseErp } from './db/migrations/001_schema_base_erp.js';
import { migracao002FundacaoDocumentosIndices } from './db/migrations/002_fundacao_documentos_indices.js';
import { migracao003GovernancaRbacOutbox } from './db/migrations/003_governanca_rbac_outbox.js';
import { migracao004HardeningOutboxDocumentos } from './db/migrations/004_hardening_outbox_documentos.js';
import { migracao005Fase2FinanceiroCompleto } from './db/migrations/005_fase2_financeiro_completo.js';
import { migracao006IntegridadeConciliacaoPix } from './db/migrations/006_fase2_1_1_integridade_conciliacao_pix.js';
import { migracao007CorretivaConciliacaoPix } from './db/migrations/007_fase2_1_1_corretiva_conciliacao_pix.js';
import { migracao008CadastroClientes } from './db/migrations/008_fase3_1_cadastro_clientes.js';
import { migracao009OrcamentosPedidosVenda } from './db/migrations/009_fase3_2_orcamentos_pedidos_venda.js';
import { migracao010IntegracaoVendasEstoqueFinanceiro } from './db/migrations/010_fase3_3_integracao_vendas_estoque_financeiro.js';
import { migracao011TabelaMargemLucro } from './db/migrations/011_tabela_margem_lucro.js';
import { migracao012MargemLucroVigencia } from './db/migrations/012_margem_lucro_vigencia.js';
import { migracao013BancosProvedorCaixa } from './db/migrations/013_bancos_provedor_caixa.js';
import { migracao014PdvCaixaSessoes } from './db/migrations/014_pdv_caixa_sessoes.js';
import { migracao015PdvVendaNumero } from './db/migrations/015_pdv_venda_numero.js';
import { migracao016FiscalFechamentos } from './db/migrations/016_fiscal_fechamentos.js';
import { migracao017NotaFiscalTitulos } from './db/migrations/017_nota_fiscal_titulos.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ_PROJETO = path.resolve(__dirname, '..', '..');

export const MIGRACOES_ERP = [
  migracao001SchemaBaseErp,
  migracao002FundacaoDocumentosIndices,
  migracao003GovernancaRbacOutbox,
  migracao004HardeningOutboxDocumentos,
  migracao005Fase2FinanceiroCompleto,
  migracao006IntegridadeConciliacaoPix,
  migracao007CorretivaConciliacaoPix,
  migracao008CadastroClientes,
  migracao009OrcamentosPedidosVenda,
  migracao010IntegracaoVendasEstoqueFinanceiro,
  migracao011TabelaMargemLucro,
  migracao012MargemLucroVigencia,
  migracao013BancosProvedorCaixa,
  migracao014PdvCaixaSessoes,
  migracao015PdvVendaNumero,
  migracao016FiscalFechamentos,
  migracao017NotaFiscalTitulos,
];

function normalizarCase(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function estaDentroDe(baseDirReal, alvoReal) {
  const baseNorm = normalizarCase(baseDirReal);
  const alvoNorm = normalizarCase(alvoReal);
  const rel = path.relative(baseNorm, alvoNorm);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolverDiretorioRealSemSymlinkExterno(caminhoArquivo, raizPermitidaReal) {
  const abs = path.resolve(caminhoArquivo);
  const dirAlvo = path.dirname(abs);
  if (fs.existsSync(abs)) {
    const stAlvo = fs.lstatSync(abs);
    if (stAlvo.isSymbolicLink()) {
      throw new Error(`Caminho recusado por ser link simbólico: "${abs}".`);
    }
  }
  const relDir = path.relative(normalizarCase(raizPermitidaReal), normalizarCase(dirAlvo));
  if (relDir.startsWith('..') || path.isAbsolute(relDir)) {
    throw new Error(`Diretório fora da área temporária autorizada: "${dirAlvo}".`);
  }
  let atual = raizPermitidaReal;
  const partes = relDir ? relDir.split(path.sep).filter(Boolean) : [];
  for (const parte of partes) {
    atual = path.join(atual, parte);
    if (fs.existsSync(atual)) {
      const st = fs.lstatSync(atual);
      if (st.isSymbolicLink()) {
        throw new Error(`Segmento de diretório é link simbólico/junction não permitido: "${atual}".`);
      }
    }
  }
  const dirReal = fs.existsSync(dirAlvo) ? fs.realpathSync(dirAlvo) : atual;
  const arquivoReal = fs.existsSync(abs) ? fs.realpathSync(abs) : path.join(dirReal, path.basename(abs));
  if (!estaDentroDe(raizPermitidaReal, arquivoReal)) {
    throw new Error(`Caminho canônico escapou do diretório temporário autorizado: "${arquivoReal}".`);
  }
  return arquivoReal;
}

export function validarCaminhoTesteIsolado(caminhoAlvo = dbPath) {
  if (!process.env.API_BANCO_SQLITE_PATH) {
    throw new Error('Testes devem definir API_BANCO_SQLITE_PATH apontando para um banco temporário isolado.');
  }
  const tmpReal = fs.realpathSync(os.tmpdir());
  const prodDirReal = fs.realpathSync(path.join(RAIZ_PROJETO, 'database'));
  const backupsDir = path.join(RAIZ_PROJETO, 'backups');
  const backupsDirReal = fs.existsSync(backupsDir) ? fs.realpathSync(backupsDir) : path.resolve(backupsDir);

  const absAlvo = path.resolve(caminhoAlvo);
  const arquivoReal = resolverDiretorioRealSemSymlinkExterno(absAlvo, tmpReal);

  if (
    normalizarCase(arquivoReal) === normalizarCase(path.join(prodDirReal, 'banco.sqlite'))
    || estaDentroDe(prodDirReal, arquivoReal)
    || estaDentroDe(backupsDirReal, arquivoReal)
  ) {
    throw new Error(`Bloqueado: caminho de teste aponta para área protegida (${arquivoReal}).`);
  }
  return arquivoReal;
}

export function classificarDestinoMigracao(caminhoAlvo = dbPath) {
  if (usaTurso) {
    return { tipo: 'externo', caminhoCanônico: dbPath };
  }
  const abs = path.resolve(caminhoAlvo);
  if (fs.existsSync(abs) && fs.lstatSync(abs).isSymbolicLink()) {
    throw new Error(`Caminho de banco recusado por ser link simbólico: "${abs}".`);
  }
  const dirAlvo = path.dirname(abs);
  if (fs.existsSync(dirAlvo) && fs.lstatSync(dirAlvo).isSymbolicLink()) {
    throw new Error(`Diretório do banco recusado por ser link simbólico/junction: "${dirAlvo}".`);
  }

  const backupsDir = path.join(RAIZ_PROJETO, 'backups');
  const backupsDirReal = fs.existsSync(backupsDir) ? fs.realpathSync(backupsDir) : path.resolve(backupsDir);
  const dirAlvoReal = fs.existsSync(dirAlvo) ? fs.realpathSync(dirAlvo) : dirAlvo;
  const alvoReal = fs.existsSync(abs) ? fs.realpathSync(abs) : path.join(dirAlvoReal, path.basename(abs));

  if (estaDentroDe(backupsDirReal, alvoReal) || normalizarCase(dirAlvoReal) === normalizarCase(backupsDirReal)) {
    throw new Error(`Operação bloqueada: proibido executar migrações em backups ("${alvoReal}").`);
  }

  const tmpReal = fs.realpathSync(os.tmpdir());
  if (estaDentroDe(tmpReal, alvoReal)) {
    return { tipo: 'temporario', caminhoCanônico: alvoReal };
  }

  const prodDirReal = fs.realpathSync(path.join(RAIZ_PROJETO, 'database'));
  const prodBancoReal = path.join(prodDirReal, 'banco.sqlite');
  if (normalizarCase(alvoReal) === normalizarCase(prodBancoReal) || estaDentroDe(prodDirReal, alvoReal)) {
    return { tipo: 'producao', caminhoCanônico: alvoReal };
  }

  return { tipo: 'externo', caminhoCanônico: alvoReal };
}

export async function verificarEstruturaEssencial() {
  const tabelasEssenciais = [
    'schema_migrations',
    'usuarios',
    'sessoes_autenticacao',
    'logs_acesso',
    'permissoes',
    'perfis',
    'outbox_eventos',
    'fornecedores',
    'produtos',
    'contas_pagar',
    'contas_receber',
    'bancos_cadastrados',
    'clientes',
    'clientes_codigos',
    'orcamentos_venda',
    'orcamentos_venda_codigos',
    'orcamentos_venda_itens',
    'pedidos_venda',
    'pedidos_venda_codigos',
    'pedidos_venda_itens',
    'vendas_historico',
    'estoque_reservas',
  ];
  const rows = await all(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${tabelasEssenciais.map(() => '?').join(',')})`,
    tabelasEssenciais
  );
  const presentes = new Set(rows.map((r) => r.name));
  const faltantes = tabelasEssenciais.filter((t) => !presentes.has(t));
  if (faltantes.length > 0) {
    throw new Error(
      `Estrutura essencial incompleta (tabelas ausentes: ${faltantes.join(', ')}). Execute "npm run migrate" ou verifique a integridade do banco.`
    );
  }

  const colsClientes = new Set((await all('PRAGMA table_info(clientes)')).map((c) => c.name));
  for (const col of ['id', 'codigo', 'tipo_pessoa', 'cpf', 'cnpj', 'nome_sistema', 'ativo']) {
    if (!colsClientes.has(col)) {
      throw new Error(`Estrutura inconsistente: coluna "${col}" ausente em "clientes".`);
    }
  }
}

export async function initDb() {
  if (!usaTurso && process.env.VERCEL === '1' && !fs.existsSync(dbPath)) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const bancoEmpacotado = path.join(RAIZ_PROJETO, 'database', 'banco.sqlite');
    if (fs.existsSync(bancoEmpacotado)) {
      fs.copyFileSync(bancoEmpacotado, dbPath);
    } else {
      await aplicarMigracoesExplicitamente({ confirmarProducao: true });
    }
  }

  abrirConexao({ criarSeNaoExistir: usaTurso });
  await configurarPragmasConexao();

  let status = await verificarMigracoesPendentes(MIGRACOES_ERP);
  if (process.env.VERCEL === '1' && (!status.inicializado || status.pendentes.length > 0) && !status.parcial) {
    await aplicarMigracoesExplicitamente({ confirmarProducao: true });
    status = await verificarMigracoesPendentes(MIGRACOES_ERP);
  }
  if (!status.inicializado) {
    if (status.parcial) {
      throw new Error(
        `Banco parcialmente inicializado (${status.tabelasExistentes} tabela(s) sem schema_migrations) em "${dbPath}". Inicialização bloqueada sem reparo automático.`
      );
    }
    throw new Error(
      `Banco de dados não inicializado (schema_migrations ausente) em "${dbPath}". Execute "npm run migrate" antes de iniciar o servidor.`
    );
  }

  if (status.pendentes.length > 0) {
    const lista = status.pendentes.map((p) => `${p.versao} (${p.nome})`).join(', ');
    throw new Error(
      `Existem migrações pendentes [${lista}]. O servidor não aplica migrações automaticamente. Execute "npm run migrate" (em produção use "--confirmar-producao").`
    );
  }

  await verificarEstruturaEssencial();
}

export async function aplicarMigracoesExplicitamente({ confirmarProducao = false } = {}) {
  const destino = classificarDestinoMigracao(dbPath);
  if (destino.tipo !== 'temporario' && !confirmarProducao) {
    throw new Error(
      `Migração bloqueada para destino "${destino.caminhoCanônico}" (${destino.tipo}). Informe "--confirmar-producao" para confirmar explicitamente.`
    );
  }

  abrirConexao({ criarSeNaoExistir: true });
  await garantirJournalModeWal();
  await configurarPragmasConexao();

  const resultado = await executarMigracoes(MIGRACOES_ERP, { validarCatalogoCompleto: true });
  await verificarEstruturaEssencial();

  const integridade = await verificarIntegridadeBanco();
  if (!integridade.integro) {
    throw new Error(`Falha de integridade após migração: ${integridade.mensagens.join('; ')}`);
  }
  const fkErros = await all('PRAGMA foreign_key_check');
  if (fkErros.length > 0) {
    throw new Error(`Violações de chave estrangeira detectadas após migração (${fkErros.length}).`);
  }

  return {
    destino,
    aplicadas: resultado.aplicadas,
    totalRegistradas: (await listarMigracoesAplicadas()).length,
    integridade,
    fkErrosCount: fkErros.length,
  };
}

export async function aplicarMigracoesTeste() {
  validarCaminhoTesteIsolado(dbPath);
  abrirConexao({ criarSeNaoExistir: true });
  await garantirJournalModeWal();
  await configurarPragmasConexao();
  const resultado = await executarMigracoes(MIGRACOES_ERP, { validarCatalogoCompleto: true });
  await verificarEstruturaEssencial();
  return resultado;
}

export {
  run,
  get,
  all,
  withTransaction,
  closeDb,
  dbPath,
  dbDir,
  verificarIntegridadeBanco,
  gerarBackupBanco,
  obterEstatisticasBanco,
  listarMigracoesAplicadas,
  verificarMigracoesPendentes,
};
