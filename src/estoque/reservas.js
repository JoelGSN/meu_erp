import crypto from 'node:crypto';
import { all, get, run, withTransaction } from '../core/db.js';
import { AppError } from '../core/erros.js';
import {
  registrarMovimentacaoEstoque,
  saldoDisponivelNoLocal,
} from './estoque.js';

const MAX_QUANTIDADE_MICROS = 1_000_000_000_000;

function erro(mensagem, status = 400) {
  return new AppError(mensagem, status);
}

function esperarMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function comRetrySqliteBusy(fn, { maxTentativas = 5, atrasoBaseMs = 40 } = {}) {
  let ultimaFalha;
  for (let tentativa = 1; tentativa <= maxTentativas; tentativa += 1) {
    try {
      return await fn();
    } catch (e) {
      const ehBusy = e?.code === 'SQLITE_BUSY' || /SQLITE_BUSY/i.test(String(e?.message || ''));
      if (!ehBusy || tentativa >= maxTentativas) throw e;
      ultimaFalha = e;
      await esperarMs(atrasoBaseMs * tentativa);
    }
  }
  throw ultimaFalha;
}

export function gerarUuidV4Deterministico(dominio, ...partes) {
  const hash = crypto
    .createHash('sha256')
    .update([String(dominio || ''), ...partes.map((p) => String(p ?? ''))].join(':'))
    .digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // versão 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variante RFC 4122
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function resolverQuantidadeMicros(payload) {
  if (payload?.quantidadeMicros !== undefined && payload?.quantidadeMicros !== null) {
    const micros = Number(payload.quantidadeMicros);
    if (!Number.isSafeInteger(micros) || micros <= 0 || micros > MAX_QUANTIDADE_MICROS) {
      throw erro('A quantidade em micros deve ser um inteiro positivo válido.');
    }
    return micros;
  }
  const entrada = String(payload?.quantidade ?? '').trim().replace(',', '.');
  const partes = entrada.match(/^(\d+)(?:\.(\d{1,6}))?$/);
  if (!partes) throw erro('Informe a quantidade com até seis casas decimais.');
  const micros = BigInt(partes[1]) * 1_000_000n + BigInt((partes[2] || '').padEnd(6, '0') || '0');
  if (micros <= 0n || micros > BigInt(MAX_QUANTIDADE_MICROS)) {
    throw erro('A quantidade deve ser maior que zero e dentro do limite permitido.');
  }
  return Number(micros);
}

function mapearReserva(row) {
  if (!row) return null;
  return {
    id: row.id,
    pedidoId: row.pedido_id,
    pedidoItemId: row.pedido_item_id,
    produtoId: row.produto_id,
    depositoId: row.deposito_id,
    unidadeMedida: row.unidade_medida,
    quantidadeMicros: Number(row.quantidade_micros),
    quantidade: Number(row.quantidade_micros) / 1_000_000,
    status: row.status,
    criadoEm: row.criado_em,
    atualizadoEm: row.atualizado_em,
  };
}

export async function listarReservasEstoque({ pedidoId = '', produtoId = '', depositoId = '', status = '' } = {}) {
  const where = [];
  const params = [];
  if (pedidoId) { where.push('pedido_id = ?'); params.push(String(pedidoId).trim()); }
  if (produtoId) { where.push('produto_id = ?'); params.push(String(produtoId).trim()); }
  if (depositoId) { where.push('deposito_id = ?'); params.push(String(depositoId).trim()); }
  if (status) {
    const st = String(status).trim().toUpperCase();
    if (!['ATIVA', 'LIBERADA', 'CONSUMIDA'].includes(st)) throw erro('Status de reserva inválido.');
    where.push('status = ?');
    params.push(st);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await all(`SELECT * FROM estoque_reservas ${whereSql} ORDER BY criado_em DESC`, params);
  return rows.map(mapearReserva);
}

export async function criarReservaEstoque(payload = {}) {
  const pedidoId = String(payload.pedidoId || payload.pedido_id || '').trim();
  const pedidoItemId = String(payload.pedidoItemId || payload.pedido_item_id || '').trim();
  const depositoId = String(payload.depositoId || payload.deposito_id || '').trim();
  const produtoInformado = payload.produtoId || payload.produto_id ? String(payload.produtoId || payload.produto_id).trim() : null;
  const unidadeInformada = payload.unidadeMedida || payload.unidade_medida
    ? String(payload.unidadeMedida || payload.unidade_medida).trim().toUpperCase()
    : null;

  if (!pedidoId) throw erro('Informe o pedido de venda.');
  if (!pedidoItemId) throw erro('Informe o item do pedido de venda.');
  if (!depositoId) throw erro('Informe o depósito para a reserva.');
  const qtdMicros = resolverQuantidadeMicros(payload);

  return comRetrySqliteBusy(() =>
    withTransaction(async () => {
      const pedido = await get(
        'SELECT id, status, deposito_id FROM pedidos_venda WHERE id = ? LIMIT 1',
        [pedidoId]
      );
      if (!pedido) throw erro('Pedido de venda não encontrado.', 404);
      if (!['ABERTO', 'CONFIRMADO'].includes(pedido.status)) {
        throw erro(`Não é possível reservar estoque para pedido com status ${pedido.status}.`, 409);
      }
      if (pedido.deposito_id && pedido.deposito_id !== depositoId) {
        throw erro('O depósito informado é incompatível com o depósito do pedido.', 409);
      }

      const deposito = await get('SELECT id, status FROM depositos WHERE id = ? LIMIT 1', [depositoId]);
      if (!deposito) throw erro('Depósito não encontrado.', 404);
      if (String(deposito.status).toUpperCase() !== 'ATIVO') {
        throw erro('Selecione um depósito ativo para reservar estoque.', 409);
      }

      const item = await get(
        'SELECT id, pedido_id, produto_id, unidade_medida, quantidade_micros FROM pedidos_venda_itens WHERE id = ? LIMIT 1',
        [pedidoItemId]
      );
      if (!item) throw erro('Item do pedido de venda não encontrado.', 404);
      if (item.pedido_id !== pedido.id) {
        throw erro('O item informado não pertence ao pedido especificado.', 409);
      }
      if (produtoInformado && produtoInformado !== item.produto_id) {
        throw erro('O produto informado é incompatível com o item do pedido.', 409);
      }
      if (unidadeInformada && unidadeInformada !== item.unidade_medida) {
        throw erro('A unidade de medida informada é incompatível com o item do pedido.', 409);
      }
      if (qtdMicros > Number(item.quantidade_micros)) {
        throw erro('A quantidade reservada não pode superar a quantidade do item do pedido.');
      }

      const produto = await get('SELECT id, unidade_medida, status FROM produtos WHERE id = ? LIMIT 1', [item.produto_id]);
      if (!produto) throw erro('Produto do item não encontrado.', 404);
      if (String(produto.status).toUpperCase() !== 'ATIVO') {
        throw erro('Não é possível reservar estoque de um produto inativo.', 409);
      }
      if (produto.unidade_medida !== item.unidade_medida) {
        throw erro('A unidade atual do produto diverge da unidade do item do pedido.', 409);
      }

      const ativa = await get(
        "SELECT id FROM estoque_reservas WHERE pedido_item_id = ? AND status = 'ATIVA' LIMIT 1",
        [item.id]
      );
      if (ativa) {
        throw erro('Já existe uma reserva ativa para este item do pedido.', 409);
      }

      const compRow = await get(
        "SELECT COALESCE(SUM(quantidade_micros), 0) AS comprometido FROM estoque_reservas WHERE pedido_item_id = ? AND status IN ('ATIVA', 'CONSUMIDA')",
        [item.id]
      );
      const comprometido = Number(compRow?.comprometido || 0);
      if (comprometido + qtdMicros > Number(item.quantidade_micros)) {
        throw erro('A quantidade acumulada reservada e consumida supera a quantidade do item do pedido.', 409);
      }

      const disponivel = await saldoDisponivelNoLocal(item.produto_id, item.unidade_medida, depositoId);
      if (disponivel < qtdMicros) {
        throw erro('Saldo disponível insuficiente no depósito para realizar a reserva.', 409);
      }

      const id = crypto.randomUUID();
      const agora = new Date().toISOString();
      try {
        await run(
          `INSERT INTO estoque_reservas
           (id, pedido_id, pedido_item_id, produto_id, deposito_id, unidade_medida, quantidade_micros, status, criado_em, atualizado_em)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'ATIVA', ?, ?)`,
          [id, pedido.id, item.id, item.produto_id, depositoId, item.unidade_medida, qtdMicros, agora, agora]
        );
      } catch (e) {
        if (/UNIQUE|CONSTRAINT/i.test(String(e?.message || ''))) {
          throw erro('Já existe uma reserva ativa para este item do pedido.', 409);
        }
        throw e;
      }

      const criada = await get('SELECT * FROM estoque_reservas WHERE id = ?', [id]);
      return mapearReserva(criada);
    })
  );
}

export async function liberarReservaEstoque(reservaId) {
  const id = String(reservaId || '').trim();
  if (!id) throw erro('Informe o identificador da reserva.');

  return comRetrySqliteBusy(() =>
    withTransaction(async () => {
      const atual = await get('SELECT * FROM estoque_reservas WHERE id = ? LIMIT 1', [id]);
      if (!atual) throw erro('Reserva de estoque não encontrada.', 404);
      if (atual.status === 'CONSUMIDA') {
        throw erro('Reserva já consumida não pode ser liberada.', 409);
      }
      if (atual.status === 'LIBERADA') {
        return { reserva: mapearReserva(atual), repetida: true };
      }

      const agora = new Date().toISOString();
      const res = await run(
        "UPDATE estoque_reservas SET status = 'LIBERADA', atualizado_em = ? WHERE id = ? AND status = 'ATIVA'",
        [agora, atual.id]
      );
      if (!res.changes) {
        throw erro('A reserva não está mais ativa para liberação.', 409);
      }

      const atualizada = await get('SELECT * FROM estoque_reservas WHERE id = ?', [atual.id]);
      return { reserva: mapearReserva(atualizada), repetida: false };
    })
  );
}

export async function consumirReservaEstoque(reservaId, opcoes = {}, usuario = null) {
  const id = String(reservaId || '').trim();
  if (!id) throw erro('Informe o identificador da reserva.');

  return comRetrySqliteBusy(() =>
    withTransaction(async () => {
      const atual = await get('SELECT * FROM estoque_reservas WHERE id = ? LIMIT 1', [id]);
      if (!atual) throw erro('Reserva de estoque não encontrada.', 404);

      if (opcoes?.produtoId && String(opcoes.produtoId).trim() !== atual.produto_id) {
        throw erro('O produto informado é incompatível com a reserva.', 409);
      }
      if (opcoes?.depositoId && String(opcoes.depositoId).trim() !== atual.deposito_id) {
        throw erro('O depósito informado é incompatível com a reserva.', 409);
      }
      if (opcoes?.quantidadeMicros !== undefined && Number(opcoes.quantidadeMicros) !== Number(atual.quantidade_micros)) {
        throw erro('A quantidade informada diverge da quantidade reservada.', 409);
      }

      if (atual.status === 'LIBERADA') {
        throw erro('Reserva liberada não pode ser consumida.', 409);
      }

      const opIdMov = opcoes?.operacaoId
        ? String(opcoes.operacaoId).trim()
        : gerarUuidV4Deterministico('ESTOQUE_CONSUMO_RESERVA', atual.id);
      const motivoMov = String(opcoes?.motivo || 'Baixa por consumo de reserva de pedido')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 500) || null;
      const referenciaMov = String(opcoes?.referencia || atual.pedido_id || '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 120) || null;
      const hashEsperado = crypto
        .createHash('sha256')
        .update(JSON.stringify({
          produtoId: atual.produto_id,
          tipo: 'SAIDA',
          valorInformado: Number(atual.quantidade_micros),
          motivo: motivoMov,
          referencia: referenciaMov,
          depositoId: atual.deposito_id,
        }))
        .digest('hex');

      if (atual.status === 'CONSUMIDA') {
        const movExistente = await get('SELECT * FROM movimentacoes_estoque WHERE operacao_id = ? LIMIT 1', [opIdMov]);
        if (
          movExistente
          && movExistente.operacao_id === opIdMov
          && movExistente.produto_id === atual.produto_id
          && movExistente.deposito_id === atual.deposito_id
          && movExistente.tipo === 'SAIDA'
          && Number(movExistente.quantidade_micros) === Number(atual.quantidade_micros)
          && movExistente.payload_hash === hashEsperado
        ) {
          return {
            reserva: mapearReserva(atual),
            movimentacaoId: movExistente.id,
            repetida: true,
          };
        }
        throw erro('Esta reserva já foi consumida.', 409);
      }

      const agora = new Date().toISOString();
      const upd = await run(
        "UPDATE estoque_reservas SET status = 'CONSUMIDA', atualizado_em = ? WHERE id = ? AND status = 'ATIVA'",
        [agora, atual.id]
      );
      if (!upd.changes) {
        throw erro('A reserva não está mais ativa para consumo.', 409);
      }

      const qtdDecimal = (BigInt(atual.quantidade_micros) / 1_000_000n).toString()
        + ((BigInt(atual.quantidade_micros) % 1_000_000n) > 0n
          ? `.${(BigInt(atual.quantidade_micros) % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')}`
          : '');

      const movRes = await registrarMovimentacaoEstoque(
        atual.produto_id,
        {
          operacaoId: opIdMov,
          tipo: 'SAIDA',
          quantidade: qtdDecimal,
          depositoId: atual.deposito_id,
          motivo: opcoes?.motivo || 'Baixa por consumo de reserva de pedido',
          referencia: opcoes?.referencia || atual.pedido_id,
          origem: 'PEDIDO_VENDA',
        },
        usuario,
        { consumirReserva: true }
      );

      if (typeof opcoes?.aposMovimentacaoTeste === 'function') {
        await opcoes.aposMovimentacaoTeste();
      }

      const consumida = await get('SELECT * FROM estoque_reservas WHERE id = ?', [atual.id]);
      return {
        reserva: mapearReserva(consumida),
        movimentacaoId: movRes.movimentacao.id,
        movimentacao: movRes.movimentacao,
        repetida: Boolean(movRes.repetida),
      };
    })
  );
}
