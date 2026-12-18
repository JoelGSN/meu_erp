import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { AppError } from '../core/erros.js';

function erro(msg, status = 400) {
  return new AppError(msg, status);
}

function agora() {
  return new Date().toISOString();
}

function hojeIso() {
  return new Date().toISOString().slice(0, 10);
}

function normalizarDataVigencia(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw erro('Informe uma data de vigência válida no formato AAAA-MM-DD.');
  }
  const [a, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d));
  if (dt.getUTCFullYear() !== a || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
    throw erro('Data de vigência inválida.');
  }
  return s;
}

function usuarioNome(u) {
  return String(u?.nomeExibicao || u?.username || 'Sistema').trim().slice(0, 120);
}

function formatarCodigoProd(codigo) {
  return `PROD${String(Number(codigo || 0)).padStart(6, '0')}`;
}

function normalizarMargemPercentual(valor) {
  const n = Number(String(valor ?? '').trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 10000) {
    throw erro('Informe uma margem de lucro percentual válida (entre 0% e 10.000%).');
  }
  return Math.round(n * 100) / 100;
}

function normalizarCentavosOpcional(valor, centavosDireto) {
  if (centavosDireto !== undefined && centavosDireto !== null && centavosDireto !== '') {
    const n = Number(centavosDireto);
    if (!Number.isSafeInteger(n) || n <= 0) throw erro('Preço base manual deve ser maior que zero.');
    return n;
  }
  if (valor === undefined || valor === null || String(valor).trim() === '') return null;
  const n = Number(String(valor).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) throw erro('Preço base manual deve ser maior que zero.');
  return Math.round(n * 100);
}

export function calcularPrecoVendaMargem(custoBaseCentavos, margemPercentual) {
  const custo = Number(custoBaseCentavos);
  const margem = Number(margemPercentual);
  if (!Number.isFinite(custo) || custo <= 0 || !Number.isFinite(margem) || margem < 0) return null;
  return Math.round(custo * (1 + margem / 100));
}

/**
 * Calcula a média aritmética (em centavos inteiros) das últimas até 3 notas de entrada do produto.
 * Prioriza notas lançadas em contas_pagar_itens (NF/conferência), com fallback para recebimentos de compra.
 */
export async function calcularCustoMedioProduto(produtoId) {
  const notasNf = await all(
    `SELECT i.valor_unitario_centavos,
            COALESCE(c.documento_numero, printf('CP%06d', c.codigo)) AS documento,
            COALESCE(c.data_emissao, c.data_lancamento) AS data_entrada,
            'NF' AS fonte
     FROM contas_pagar_itens i
     JOIN contas_pagar c ON c.id = i.conta_id
     WHERE i.produto_id = ?
       AND c.status <> 'CANCELADO'
       AND i.valor_unitario_centavos > 0
     ORDER BY COALESCE(c.data_emissao, c.data_lancamento) DESC, i.criado_em DESC
     LIMIT 3`,
    [produtoId]
  );

  let notas = notasNf;
  if (!notas.length) {
    notas = await all(
      `SELECT oci.valor_unitario_centavos,
              COALESCE(rc.documento_numero, printf('OC%06d', oc.codigo)) AS documento,
              COALESCE(rc.data_emissao_nf, substr(rc.recebido_em, 1, 10)) AS data_entrada,
              'RECEBIMENTO_COMPRA' AS fonte
       FROM recebimentos_compra_itens ri
       JOIN recebimentos_compra rc ON rc.id = ri.recebimento_id
       JOIN ordens_compra_itens oci ON oci.id = ri.ordem_item_id
       JOIN ordens_compra oc ON oc.id = rc.ordem_id
       WHERE ri.produto_id = ?
         AND rc.estornado_em IS NULL
         AND oci.valor_unitario_centavos > 0
       ORDER BY rc.recebido_em DESC
       LIMIT 3`,
      [produtoId]
    );
  }

  const qtdNotas = notas.length;
  const custoMedioCentavos = qtdNotas > 0
    ? Math.round(notas.reduce((s, n) => s + Number(n.valor_unitario_centavos), 0) / qtdNotas)
    : null;

  return {
    notas: notas.map((n) => ({
      documento: n.documento || '—',
      dataEntrada: n.data_entrada || null,
      valorUnitarioCentavos: Number(n.valor_unitario_centavos),
      fonte: n.fonte,
    })),
    qtdNotas,
    custoMedioCentavos,
  };
}

export async function obterPrecoTabeladoProduto(produtoId) {
  const id = String(produtoId || '').trim();
  if (!id) throw erro('Produto não informado.');

  const prod = await get(
    `SELECT p.id, p.codigo, p.nome, p.unidade_medida, p.status,
            m.preco_base_manual_centavos, m.margem_percentual,
            m.margem_programada_percentual, m.data_vigencia_programada,
            m.atualizado_por_nome, m.atualizado_em
     FROM produtos p
     LEFT JOIN produtos_margens_lucro m ON m.produto_id = p.id
     WHERE p.id = ?`,
    [id]
  );
  if (!prod) throw erro('Produto não encontrado.', 404);

  const { notas, qtdNotas, custoMedioCentavos } = await calcularCustoMedioProduto(id);
  const temMargemRegistro = prod.margem_percentual !== null && prod.margem_percentual !== undefined;
  const precoBaseManualCentavos = prod.preco_base_manual_centavos !== null && prod.preco_base_manual_centavos !== undefined
    ? Number(prod.preco_base_manual_centavos)
    : null;

  const custoBaseCentavos = custoMedioCentavos !== null ? custoMedioCentavos : precoBaseManualCentavos;
  const origemCusto = custoMedioCentavos !== null ? 'NOTAS_ENTRADA' : (precoBaseManualCentavos !== null ? 'MANUAL' : null);

  const hoje = hojeIso();
  const temProgramada = prod.margem_programada_percentual !== null
    && prod.margem_programada_percentual !== undefined
    && Boolean(prod.data_vigencia_programada);
  const programadaVigente = temProgramada && String(prod.data_vigencia_programada) <= hoje;
  const programadaFutura = temProgramada && String(prod.data_vigencia_programada) > hoje;

  const margemPercentual = programadaVigente
    ? Number(prod.margem_programada_percentual)
    : (temMargemRegistro ? Number(prod.margem_percentual) : null);
  const margemProgramadaPercentual = programadaFutura ? Number(prod.margem_programada_percentual) : null;
  const dataVigenciaProgramada = programadaFutura ? String(prod.data_vigencia_programada) : null;

  const precoVendaCentavos = margemPercentual !== null && custoBaseCentavos
    ? calcularPrecoVendaMargem(custoBaseCentavos, margemPercentual)
    : null;
  const precoVendaProgramadoCentavos = margemProgramadaPercentual !== null && custoBaseCentavos
    ? calcularPrecoVendaMargem(custoBaseCentavos, margemProgramadaPercentual)
    : null;

  return {
    produtoId: prod.id,
    codigoProduto: formatarCodigoProd(prod.codigo),
    nomeProduto: prod.nome,
    unidadeMedida: prod.unidade_medida,
    status: prod.status,
    possuiMargem: Boolean(margemPercentual !== null && precoVendaCentavos && precoVendaCentavos > 0),
    margemPercentual,
    margemProgramadaPercentual,
    dataVigenciaProgramada,
    precoVendaProgramadoCentavos,
    precoBaseManualCentavos,
    custoMedioCentavos,
    custoBaseCentavos,
    origemCusto,
    qtdNotas,
    notas,
    precoVendaCentavos,
    atualizadoPorNome: prod.atualizado_por_nome || null,
    atualizadoEm: prod.atualizado_em || null,
  };
}

export async function listarMargensLucro({ busca = '', apenasComMargem = false } = {}) {
  const where = ["p.status = 'ATIVO'"];
  const params = [];
  if (String(busca || '').trim()) {
    const q = `%${String(busca).trim()}%`;
    where.push("(p.nome LIKE ? OR printf('PROD%06d', p.codigo) LIKE ?)");
    params.push(q, q);
  }
  if (apenasComMargem) {
    where.push('m.produto_id IS NOT NULL');
  }

  const rows = await all(
    `SELECT p.id FROM produtos p
     LEFT JOIN produtos_margens_lucro m ON m.produto_id = p.id
     WHERE ${where.join(' AND ')}
     ORDER BY p.nome ASC
     LIMIT 300`,
    params
  );

  const itens = [];
  for (const r of rows) {
    itens.push(await obterPrecoTabeladoProduto(r.id));
  }
  return itens;
}

export async function listarHistoricoMargem(produtoId) {
  const id = String(produtoId || '').trim();
  if (!id) throw erro('Produto não informado.');
  return all(
    `SELECT h.*, printf('PROD%06d', p.codigo) AS produto_codigo, p.nome AS produto_nome
     FROM produtos_margens_historico h
     JOIN produtos p ON p.id = h.produto_id
     WHERE h.produto_id = ?
     ORDER BY h.criado_em DESC, h.rowid DESC
     LIMIT 50`,
    [id]
  );
}

export async function listarHistoricoMargensGeral({ produtoId = '', busca = '' } = {}) {
  const where = [];
  const params = [];
  const pid = String(produtoId || '').trim();
  const q = String(busca || '').trim();
  if (pid) {
    where.push('h.produto_id = ?');
    params.push(pid);
  }
  if (q) {
    where.push("(p.nome LIKE ? OR printf('PROD%06d', p.codigo) LIKE ?)");
    params.push(`%${q}%`, `%${q}%`);
  }
  const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return all(
    `SELECT h.*, printf('PROD%06d', p.codigo) AS produto_codigo, p.nome AS produto_nome
     FROM produtos_margens_historico h
     JOIN produtos p ON p.id = h.produto_id
     ${sqlWhere}
     ORDER BY h.criado_em DESC, h.rowid DESC
     LIMIT 100`,
    params
  );
}

export async function salvarMargemLucro(produtoId, payload, usuario) {
  const id = String(produtoId || '').trim();
  if (!id) throw erro('Selecione o produto para cadastrar ou editar a margem de lucro.');

  const margemPercentual = normalizarMargemPercentual(payload?.margemPercentual ?? payload?.margem_percentual);
  const precoBaseManualCentavos = normalizarCentavosOpcional(
    payload?.precoBaseManual ?? payload?.preco_base_manual,
    payload?.precoBaseManualCentavos ?? payload?.preco_base_manual_centavos
  );
  const dataVigencia = normalizarDataVigencia(payload?.dataVigencia ?? payload?.data_vigencia);

  return withTransaction(async () => {
    const prod = await get('SELECT id, nome, status FROM produtos WHERE id = ?', [id]);
    if (!prod) throw erro('Produto não encontrado.', 404);
    if (String(prod.status).toUpperCase() !== 'ATIVO') {
      throw erro(`O produto "${prod.nome}" está inativo e não pode receber margem de lucro.`, 409);
    }

    const { qtdNotas, custoMedioCentavos } = await calcularCustoMedioProduto(id);
    const custoBaseCentavos = custoMedioCentavos !== null ? custoMedioCentavos : precoBaseManualCentavos;
    if (!custoBaseCentavos || custoBaseCentavos <= 0) {
      throw erro('Este produto ainda não possui notas de entrada no estoque. Informe um Preço Base manual (R$) maior que zero para calcular o preço de venda.');
    }
    const origemCusto = custoMedioCentavos !== null ? 'NOTAS_ENTRADA' : 'MANUAL';
    const precoVendaCentavos = calcularPrecoVendaMargem(custoBaseCentavos, margemPercentual);

    const existente = await get(
      'SELECT margem_percentual, margem_programada_percentual, data_vigencia_programada FROM produtos_margens_lucro WHERE produto_id = ?',
      [id]
    );
    const hoje = hojeIso();
    const ehFutura = Boolean(dataVigencia && dataVigencia > hoje);
    if (ehFutura && !existente) {
      throw erro('Cadastre primeiro uma margem vigente imediata antes de programar uma alteração para data futura.');
    }

    const margemAtualEfetiva = existente
      ? (existente.margem_programada_percentual !== null && existente.margem_programada_percentual !== undefined
        && existente.data_vigencia_programada && String(existente.data_vigencia_programada) <= hoje
        ? Number(existente.margem_programada_percentual)
        : Number(existente.margem_percentual))
      : null;

    const ts = agora();
    const uNome = usuarioNome(usuario);
    const uId = usuario?.id || 'sistema';

    if (ehFutura) {
      await run(
        `UPDATE produtos_margens_lucro
         SET preco_base_manual_centavos = ?, margem_percentual = ?,
             margem_programada_percentual = ?, data_vigencia_programada = ?,
             atualizado_por = ?, atualizado_por_nome = ?, atualizado_em = ?
         WHERE produto_id = ?`,
        [precoBaseManualCentavos, margemAtualEfetiva, margemPercentual, dataVigencia, uId, uNome, ts, id]
      );
    } else if (existente) {
      await run(
        `UPDATE produtos_margens_lucro
         SET preco_base_manual_centavos = ?, margem_percentual = ?,
             margem_programada_percentual = NULL, data_vigencia_programada = NULL,
             atualizado_por = ?, atualizado_por_nome = ?, atualizado_em = ?
         WHERE produto_id = ?`,
        [precoBaseManualCentavos, margemPercentual, uId, uNome, ts, id]
      );
    } else {
      await run(
        `INSERT INTO produtos_margens_lucro
         (produto_id, preco_base_manual_centavos, margem_percentual,
          margem_programada_percentual, data_vigencia_programada,
          atualizado_por, atualizado_por_nome, criado_em, atualizado_em)
         VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
        [id, precoBaseManualCentavos, margemPercentual, uId, uNome, ts, ts]
      );
    }

    await run(
      `INSERT INTO produtos_margens_historico
       (id, produto_id, custo_base_centavos, origem_custo, qtd_notas_utilizadas,
        margem_percentual_anterior, margem_percentual_nova, preco_venda_centavos, data_vigencia, usuario_id, usuario_nome, criado_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        id,
        custoBaseCentavos,
        origemCusto,
        qtdNotas,
        margemAtualEfetiva,
        margemPercentual,
        precoVendaCentavos,
        dataVigencia || hoje,
        uId,
        uNome,
        ts,
      ]
    );

    return obterPrecoTabeladoProduto(id);
  });
}

export async function excluirHistoricoMargem(produtoId, historicoId) {
  const pid = String(produtoId || '').trim();
  const hid = String(historicoId || '').trim();
  if (!pid || !hid) throw erro('Produto ou registro do histórico não informado.');

  return withTransaction(async () => {
    const reg = await get(
      `SELECT id, produto_id, margem_percentual_nova, data_vigencia, criado_em
       FROM produtos_margens_historico
       WHERE id = ? AND produto_id = ?`,
      [hid, pid]
    );
    if (!reg) throw erro('Registro do histórico de margem não encontrado.', 404);

    const prod = await get('SELECT id, codigo, nome FROM produtos WHERE id = ?', [pid]);
    if (!prod) throw erro('Produto não encontrado.', 404);

    const ultimoAntes = await get(
      `SELECT id FROM produtos_margens_historico
       WHERE produto_id = ?
       ORDER BY criado_em DESC, rowid DESC
       LIMIT 1`,
      [pid]
    );
    const eraMaisRecente = ultimoAntes && ultimoAntes.id === reg.id;

    await run('DELETE FROM produtos_margens_historico WHERE id = ? AND produto_id = ?', [hid, pid]);

    const restante = await get(
      'SELECT id FROM produtos_margens_historico WHERE produto_id = ? LIMIT 1',
      [pid]
    );

    const atual = await get(
      `SELECT produto_id, margem_percentual, margem_programada_percentual, data_vigencia_programada
       FROM produtos_margens_lucro
       WHERE produto_id = ?`,
      [pid]
    );

    if (!restante) {
      if (atual) {
        await run('DELETE FROM produtos_margens_lucro WHERE produto_id = ?', [pid]);
      }
    } else if (atual) {
      const hoje = hojeIso();
      const cancelaProgramada = Boolean(
        atual.data_vigencia_programada
        && reg.data_vigencia
        && String(reg.data_vigencia) === String(atual.data_vigencia_programada)
        && Number(reg.margem_percentual_nova) === Number(atual.margem_programada_percentual)
        && String(reg.data_vigencia) > hoje
      );

      if (cancelaProgramada) {
        await run(
          `UPDATE produtos_margens_lucro
           SET margem_programada_percentual = NULL, data_vigencia_programada = NULL, atualizado_em = ?
           WHERE produto_id = ?`,
          [agora(), pid]
        );
      } else if (eraMaisRecente) {
        const anteriorVigente = await get(
          `SELECT margem_percentual_nova, data_vigencia
           FROM produtos_margens_historico
           WHERE produto_id = ? AND (data_vigencia IS NULL OR data_vigencia <= ?)
           ORDER BY criado_em DESC, rowid DESC
           LIMIT 1`,
          [pid, hoje]
        );

        if (anteriorVigente) {
          await run(
            `UPDATE produtos_margens_lucro
             SET margem_percentual = ?, atualizado_em = ?
             WHERE produto_id = ?`,
            [Number(anteriorVigente.margem_percentual_nova), agora(), pid]
          );
        }
      }
    }

    return {
      removido: {
        id: reg.id,
        margemPercentualNova: Number(reg.margem_percentual_nova),
        dataVigencia: reg.data_vigencia || null,
        codigoProduto: formatarCodigoProd(prod.codigo),
        nomeProduto: prod.nome,
      },
      item: await obterPrecoTabeladoProduto(pid),
    };
  });
}
