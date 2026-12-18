(function () {
  const el = (id) => document.getElementById(id);
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  let clientes = [];
  let produtos = [];
  let condicoes = [];
  let depositos = [];
  let pedidoAtual = null;
  let operacaoEmAndamento = false;
  const operacaoIdFaturamento = new Map();

  function moeda(centavos) {
    return (Number(centavos || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function paraCentavos(valorStr) {
    const n = Number(String(valorStr || '0').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  }
  function formatarQtdMicros(micros) {
    const m = Math.max(0, Math.round(Number(micros || 0)));
    const intPart = Math.floor(m / 1_000_000);
    const fracPart = String(m % 1_000_000).padStart(6, '0').replace(/0+$/, '');
    return fracPart ? `${intPart}.${fracPart}` : String(intPart);
  }
  function formatarDataBr(iso) {
    const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || '—');
  }
  function statusMsg(msg, erro = false) {
    const p = el('statusPedido');
    p.textContent = msg || '';
    p.classList.toggle('status-erro', Boolean(erro));
  }
  function temPermissao(codigo) {
    const u = window.__usuarioAutenticado;
    if (!u) return false;
    if (String(u.perfil) === 'PROPRIETARIO') return true;
    return u.flags?.[codigo] === true || Number(u.flags?.[codigo]) === 1;
  }

  async function api(caminho, opcoes = {}) {
    const headers = { ...(opcoes.headers || {}) };
    if (opcoes.body) headers['Content-Type'] = 'application/json';
    const token = sessionStorage.getItem(CHAVE_SESSAO) || '';
    if (token) headers['x-session-token'] = token;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let resp;
    try {
      resp = await fetch(caminho, { ...opcoes, headers, signal: controller.signal });
    } catch (err) {
      const e = new Error(err?.name === 'AbortError'
        ? 'Tempo limite excedido ao comunicar com o servidor.'
        : 'Falha de conexão com o servidor.');
      e.ehErroRede = true;
      throw e;
    } finally {
      clearTimeout(timer);
    }

    const dados = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) window.location.replace('/login.html');
      const e = new Error(dados.error || `Erro HTTP ${resp.status} ao processar solicitação.`);
      e.status = resp.status;
      throw e;
    }
    return dados;
  }

  function preencherSelect(selectEl, lista, textoFn, placeholder) {
    if (!selectEl) return;
    selectEl.replaceChildren();
    const opt0 = document.createElement('option');
    opt0.value = '';
    opt0.textContent = placeholder;
    selectEl.appendChild(opt0);
    for (const item of lista) {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = textoFn(item);
      selectEl.appendChild(opt);
    }
  }

  function recalcularTotais() {
    let subtotal = 0;
    for (const tr of el('tbodyItensPed').querySelectorAll('tr')) {
      const qtd = Number(String(tr.querySelector('.item-qtd').value || '0').replace(',', '.')) || 0;
      const unit = paraCentavos(tr.querySelector('.item-unit').value);
      const desc = paraCentavos(tr.querySelector('.item-desc').value);
      const total = Math.max(0, Math.round(qtd * unit) - desc);
      tr.querySelector('.item-total').textContent = moeda(total);
      subtotal += total;
    }
    const descGeral = paraCentavos(el('pedDesconto').value);
    el('pedSubtotalTexto').textContent = moeda(subtotal);
    el('pedDescontoTexto').textContent = moeda(descGeral);
    el('pedTotalTexto').textContent = moeda(Math.max(0, subtotal - descGeral));
  }

  function adicionarLinhaItem(item = null, somenteLeitura = false) {
    const tr = document.createElement('tr');
    const tdProd = document.createElement('td');
    const sel = document.createElement('select');
    sel.className = 'item-prod';
    sel.required = true;
    sel.disabled = somenteLeitura;
    preencherSelect(sel, produtos, (p) => `${p.codigoFormatado || ''} - ${p.nome} (${p.unidadeMedida})`, 'Selecione...');
    if (item?.produtoId) sel.value = item.produtoId;
    tdProd.appendChild(sel);

    const tdQtd = document.createElement('td');
    const inpQtd = document.createElement('input');
    inpQtd.type = 'number'; inpQtd.className = 'item-qtd'; inpQtd.min = '0.000001'; inpQtd.step = 'any'; inpQtd.required = true;
    inpQtd.disabled = somenteLeitura;
    inpQtd.value = item ? String(item.quantidade) : '1';
    inpQtd.addEventListener('input', recalcularTotais);
    tdQtd.appendChild(inpQtd);

    const tdUnit = document.createElement('td');
    const inpUnit = document.createElement('input');
    inpUnit.type = 'number'; inpUnit.className = 'item-unit'; inpUnit.min = '0'; inpUnit.step = '0.01'; inpUnit.required = true;
    inpUnit.disabled = somenteLeitura;
    inpUnit.value = item ? (item.valorUnitarioCentavos / 100).toFixed(2) : '0.00';
    inpUnit.addEventListener('input', recalcularTotais);
    tdUnit.appendChild(inpUnit);

    const tdDesc = document.createElement('td');
    const inpDesc = document.createElement('input');
    inpDesc.type = 'number'; inpDesc.className = 'item-desc'; inpDesc.min = '0'; inpDesc.step = '0.01';
    inpDesc.disabled = somenteLeitura;
    inpDesc.value = item ? (item.descontoCentavos / 100).toFixed(2) : '0.00';
    inpDesc.addEventListener('input', recalcularTotais);
    tdDesc.appendChild(inpDesc);

    const tdTot = document.createElement('td');
    tdTot.className = 'item-total';
    tdTot.textContent = moeda(0);

    const tdAc = document.createElement('td');
    tdAc.className = 'sem-impressao';
    const btnRem = document.createElement('button');
    btnRem.type = 'button'; btnRem.className = 'sec'; btnRem.textContent = 'Remover';
    btnRem.disabled = somenteLeitura;
    btnRem.addEventListener('click', () => {
      if (!somenteLeitura && el('tbodyItensPed').children.length > 1) { tr.remove(); recalcularTotais(); }
    });
    tdAc.appendChild(btnRem);

    tr.append(tdProd, tdQtd, tdUnit, tdDesc, tdTot, tdAc);
    el('tbodyItensPed').appendChild(tr);
    recalcularTotais();
  }

  function atualizarBotoesStatus(ped) {
    const st = ped?.status || '';
    const editavel = !ped || st === 'ABERTO';
    el('pedClienteId').disabled = !editavel;
    el('pedCondicaoId').disabled = !editavel;
    el('pedPrevisao').disabled = !editavel;
    el('pedDesconto').disabled = !editavel;
    el('pedObservacoes').disabled = !editavel;
    el('btnAddItemPed').disabled = !editavel;

    el('btnSalvarPed').hidden = Boolean(ped && st !== 'ABERTO');
    el('btnConfirmarPed').hidden = st !== 'ABERTO';
    el('btnFaturarPed').hidden = st !== 'CONFIRMADO';
    el('btnCancelarPed').hidden = !['ABERTO', 'CONFIRMADO'].includes(st);
  }

  function nomeProdutoPorId(id) {
    const p = produtos.find((x) => x.id === id);
    return p ? `${p.codigoFormatado || ''} - ${p.nome}` : id;
  }

  function nomeDepositoPorId(id) {
    const d = depositos.find((x) => x.id === id);
    return d ? `${d.codigo || ''} - ${d.nome}` : id;
  }

  function renderizarReservas(ped, reservasLista = null) {
    const box = el('boxReservasPed');
    if (!ped) {
      box.hidden = true;
      return;
    }
    const podeVerReservas = temPermissao('vendas.reserva.consultar')
      || temPermissao('vendas.reserva.criar')
      || temPermissao('vendas.reserva.liberar')
      || temPermissao('vendas.pedido.visualizar');
    box.hidden = !podeVerReservas;
    if (!podeVerReservas) return;

    const lista = Array.isArray(reservasLista) ? reservasLista : (ped.reservas || []);
    const podeCriar = ['ABERTO', 'CONFIRMADO'].includes(ped.status) && temPermissao('vendas.reserva.criar');
    el('boxFormReservaPed').hidden = !podeCriar;

    preencherSelect(
      el('resItemId'),
      ped.itens || [],
      (it) => `${it.codigoProduto || ''} - ${it.nomeProduto} (Qtd: ${it.quantidade} ${it.unidadeMedida})`,
      'Selecione o item...'
    );
    preencherSelect(
      el('resDepositoId'),
      depositos,
      (d) => `${d.codigo ? `${d.codigo} - ` : ''}${d.nome}`,
      depositos.length ? 'Selecione o depósito...' : 'Nenhum depósito ativo disponível'
    );

    // Cobertura por item (em micros inteiros, ignorando LIBERADA)
    const tbCob = el('tbodyCoberturaReservas');
    tbCob.replaceChildren();
    for (const it of ped.itens || []) {
      const solicitada = Math.round(Number(it.quantidadeMicros || 0));
      const doItem = lista.filter((r) => r.pedidoItemId === it.id);
      const ativa = doItem.filter((r) => r.status === 'ATIVA').reduce((s, r) => s + Math.round(Number(r.quantidadeMicros || 0)), 0);
      const consumida = doItem.filter((r) => r.status === 'CONSUMIDA').reduce((s, r) => s + Math.round(Number(r.quantidadeMicros || 0)), 0);
      const pendente = Math.max(0, solicitada - ativa - consumida);

      const tr = document.createElement('tr');
      const tdNome = document.createElement('td'); tdNome.textContent = `${it.codigoProduto || ''} - ${it.nomeProduto} (${it.unidadeMedida})`;
      const tdSol = document.createElement('td'); tdSol.textContent = formatarQtdMicros(solicitada);
      const tdAtv = document.createElement('td'); tdAtv.textContent = formatarQtdMicros(ativa);
      const tdCon = document.createElement('td'); tdCon.textContent = formatarQtdMicros(consumida);
      const tdPen = document.createElement('td'); tdPen.textContent = formatarQtdMicros(pendente);
      tr.append(tdNome, tdSol, tdAtv, tdCon, tdPen);
      tbCob.appendChild(tr);
    }

    // Lista de reservas
    const tbRes = el('tbodyReservasPed');
    tbRes.replaceChildren();
    if (!lista.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.textContent = 'Nenhuma reserva registrada para este pedido.';
      tr.appendChild(td);
      tbRes.appendChild(tr);
      return;
    }

    const podeLiberarPedido = ['ABERTO', 'CONFIRMADO'].includes(ped.status) && temPermissao('vendas.reserva.liberar');
    for (const r of lista) {
      const tr = document.createElement('tr');
      const tdId = document.createElement('td'); tdId.textContent = String(r.id || '').slice(0, 8); tdId.title = r.id;
      const tdProd = document.createElement('td'); tdProd.textContent = nomeProdutoPorId(r.produtoId);
      const tdDep = document.createElement('td'); tdDep.textContent = nomeDepositoPorId(r.depositoId);
      const tdQtd = document.createElement('td'); tdQtd.textContent = `${formatarQtdMicros(r.quantidadeMicros)} ${r.unidadeMedida || ''}`.trim();
      const tdSt = document.createElement('td');
      const sp = document.createElement('span');
      sp.className = `badge badge-${r.status}`;
      sp.textContent = r.status;
      tdSt.appendChild(sp);
      const tdDt = document.createElement('td'); tdDt.textContent = r.criadoEm ? r.criadoEm.slice(0, 19).replace('T', ' ') : '—';
      const tdAc = document.createElement('td');
      tdAc.className = 'sem-impressao';

      if (r.status === 'ATIVA' && podeLiberarPedido) {
        const btnLib = document.createElement('button');
        btnLib.type = 'button';
        btnLib.className = 'warn';
        btnLib.textContent = 'Liberar';
        btnLib.dataset.permissao = 'vendas.reserva.liberar';
        btnLib.addEventListener('click', () => liberarReserva(ped.id, r));
        tdAc.appendChild(btnLib);
      } else {
        tdAc.textContent = '—';
      }

      tr.append(tdId, tdProd, tdDep, tdQtd, tdSt, tdDt, tdAc);
      tbRes.appendChild(tr);
    }
  }

  function renderizarFinanceiro(ped) {
    const box = el('boxFinanceiroPed');
    const cr = ped?.contaReceber;
    const tb = el('tbodyParcelasFinPed');
    if (!ped || !cr) {
      box.hidden = true;
      if (tb) tb.replaceChildren();
      return;
    }
    el('finTituloNumero').textContent = cr.numero || cr.id;
    el('finTituloStatus').textContent = cr.status || '—';
    el('finTituloValor').textContent = moeda(cr.valorReconhecidoCentavos);
    el('finTituloEmissao').textContent = formatarDataBr(cr.dataEmissao);
    el('finPedidoCodigo').textContent = ped.codigoFormatado || ped.id;

    if (tb) {
      tb.replaceChildren();
      const parcelas = Array.isArray(cr.parcelas) ? cr.parcelas : [];
      if (!parcelas.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 6;
        td.textContent = 'Nenhuma parcela registrada para este título.';
        tr.appendChild(td);
        tb.appendChild(tr);
      } else {
        for (const p of parcelas) {
          const tr = document.createElement('tr');
          const tdNum = document.createElement('td'); tdNum.textContent = `${p.numero}/${p.totalParcelas}`;
          const tdVenc = document.createElement('td'); tdVenc.textContent = formatarDataBr(p.vencimento);
          const tdOrig = document.createElement('td'); tdOrig.textContent = moeda(p.valorOriginalCentavos);
          const tdRec = document.createElement('td'); tdRec.textContent = moeda(p.recebidoCentavos);
          const tdSal = document.createElement('td'); tdSal.textContent = moeda(p.saldoCentavos);
          const tdSt = document.createElement('td');
          const sp = document.createElement('span');
          sp.className = `badge badge-${p.status}`;
          sp.textContent = p.status;
          tdSt.appendChild(sp);
          tr.append(tdNum, tdVenc, tdOrig, tdRec, tdSal, tdSt);
          tb.appendChild(tr);
        }
      }
    }
    box.hidden = false;
  }

  function limparFormulario() {
    pedidoAtual = null;
    el('formPedido').reset();
    el('pedidoId').value = '';
    el('tituloFormPed').textContent = 'Novo Pedido de Venda';
    el('tbodyItensPed').replaceChildren();
    adicionarLinhaItem();
    atualizarBotoesStatus(null);
    el('boxReservasPed').hidden = true;
    el('boxFinanceiroPed').hidden = true;
    el('boxHistoricoPed').hidden = true;
    statusMsg('');
  }

  function carregarPedidoNaTela(ped) {
    pedidoAtual = ped;
    el('pedidoId').value = ped.id;
    el('tituloFormPed').textContent = `Pedido ${ped.codigoFormatado} (${ped.status})`;
    el('pedClienteId').value = ped.clienteId;
    el('pedCondicaoId').value = ped.condicaoPagamentoId;
    el('pedPrevisao').value = ped.previsaoEntregaEm || '';
    el('pedDesconto').value = (ped.descontoCentavos / 100).toFixed(2);
    el('pedObservacoes').value = ped.observacoes || '';
    const somenteLeitura = ped.status !== 'ABERTO';
    el('tbodyItensPed').replaceChildren();
    for (const it of ped.itens || []) adicionarLinhaItem(it, somenteLeitura);
    atualizarBotoesStatus(ped);
    renderizarReservas(ped);
    renderizarFinanceiro(ped);

    const ul = el('listaHistoricoPed');
    ul.replaceChildren();
    for (const h of ped.historico || []) {
      const li = document.createElement('li');
      li.textContent = `${h.criado_em.slice(0, 19).replace('T', ' ')} — ${h.evento} (${h.usuario_nome || 'Sistema'})`;
      ul.appendChild(li);
    }
    el('boxHistoricoPed').hidden = !(ped.historico && ped.historico.length);
  }

  async function reconsultarPedidoAposFalha(pedidoId, acaoDescricao) {
    try {
      const res = await api(`/api/vendas/pedidos/${pedidoId}`);
      carregarPedidoNaTela(res.pedido);
      await carregarLista();
      statusMsg(`Falha de comunicação ao ${acaoDescricao}. O estado atual do pedido foi atualizado; confira antes de tentar novamente.`, true);
    } catch {
      statusMsg(`Falha de comunicação ao ${acaoDescricao}. Não foi possível confirmar o estado no servidor; atualize a tela antes de repetir.`, true);
    }
  }

  async function carregarLista() {
    const params = new URLSearchParams();
    if (el('buscaPed').value.trim()) params.set('q', el('buscaPed').value.trim());
    if (el('filtroStatusPed').value) params.set('status', el('filtroStatusPed').value);
    const { pedidos } = await api(`/api/vendas/pedidos?${params.toString()}`);
    const tbody = el('tbodyListaPed');
    tbody.replaceChildren();
    for (const p of pedidos || []) {
      const tr = document.createElement('tr');
      const tdCod = document.createElement('td'); tdCod.textContent = p.codigoFormatado;
      const tdOrg = document.createElement('td'); tdOrg.textContent = p.orcamentoCodigoFormatado || 'Direto';
      const tdCli = document.createElement('td'); tdCli.textContent = p.clienteNome || '';
      const tdCond = document.createElement('td'); tdCond.textContent = p.condicaoPagamentoNome || '';
      const tdTot = document.createElement('td'); tdTot.textContent = moeda(p.valorTotalCentavos);
      const tdSt = document.createElement('td');
      const sp = document.createElement('span');
      sp.className = `badge badge-${p.status}`;
      sp.textContent = p.status;
      tdSt.appendChild(sp);
      const tdFat = document.createElement('td');
      tdFat.textContent = p.contaReceberId ? 'Faturado' : '—';
      const tdAc = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'sec'; btn.textContent = 'Abrir';
      btn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/vendas/pedidos/${p.id}`);
          carregarPedidoNaTela(res.pedido);
          statusMsg('');
        } catch (err) { statusMsg(err.message, true); }
      });
      tdAc.appendChild(btn);
      tr.append(tdCod, tdOrg, tdCli, tdCond, tdTot, tdSt, tdFat, tdAc);
      tbody.appendChild(tr);
    }
  }

  async function atualizarReservasDoPedidoAtual() {
    if (!pedidoAtual?.id) return;
    const pedId = pedidoAtual.id;
    try {
      const [pedRes, resRes] = await Promise.all([
        api(`/api/vendas/pedidos/${pedId}`),
        temPermissao('vendas.reserva.consultar')
          ? api(`/api/vendas/pedidos/${pedId}/reservas`)
          : Promise.resolve(null),
      ]);
      carregarPedidoNaTela(pedRes.pedido);
      if (resRes?.reservas) renderizarReservas(pedRes.pedido, resRes.reservas);
    } catch (err) {
      statusMsg(err.message, true);
    }
  }

  async function liberarReserva(pedidoId, reserva) {
    if (operacaoEmAndamento) return;
    if (!window.confirm(`Confirma a liberação da reserva (${formatarQtdMicros(reserva.quantidadeMicros)} ${reserva.unidadeMedida || ''})?`)) return;
    operacaoEmAndamento = true;
    try {
      const res = await api(`/api/vendas/pedidos/${pedidoId}/reservas/${reserva.id}/liberar`, { method: 'POST' });
      await atualizarReservasDoPedidoAtual();
      statusMsg(res.repetida ? 'Reserva já estava liberada.' : 'Reserva liberada com sucesso.');
    } catch (err) {
      if (err.ehErroRede) {
        await reconsultarPedidoAposFalha(pedidoId, 'liberar reserva');
      } else {
        statusMsg(err.message, true);
      }
    } finally {
      operacaoEmAndamento = false;
    }
  }

  el('btnAtualizarReservasPed').addEventListener('click', atualizarReservasDoPedidoAtual);

  el('btnReservarEstoque').addEventListener('click', async () => {
    if (operacaoEmAndamento || !pedidoAtual?.id) return;
    const pedidoId = pedidoAtual.id;
    const pedidoItemId = el('resItemId').value;
    const depositoId = el('resDepositoId').value;
    const quantidade = String(el('resQuantidade').value || '').trim();
    if (!pedidoItemId) { statusMsg('Selecione o item do pedido para reservar.', true); return; }
    if (!depositoId) { statusMsg('Selecione o depósito para reservar.', true); return; }
    if (!quantidade || Number(quantidade.replace(',', '.')) <= 0) {
      statusMsg('Informe uma quantidade positiva para reserva.', true);
      return;
    }

    operacaoEmAndamento = true;
    const btn = el('btnReservarEstoque');
    btn.disabled = true;
    try {
      await api(`/api/vendas/pedidos/${pedidoId}/reservas`, {
        method: 'POST',
        body: JSON.stringify({ pedidoItemId, depositoId, quantidade }),
      });
      el('resQuantidade').value = '';
      await atualizarReservasDoPedidoAtual();
      statusMsg('Reserva de estoque registrada com sucesso.');
    } catch (err) {
      if (err.ehErroRede) {
        await reconsultarPedidoAposFalha(pedidoId, 'reservar estoque');
      } else {
        statusMsg(err.message, true);
      }
    } finally {
      operacaoEmAndamento = false;
      btn.disabled = false;
    }
  });

  el('btnFaturarPed').addEventListener('click', async () => {
    if (operacaoEmAndamento || !pedidoAtual?.id) return;
    if (pedidoAtual.status !== 'CONFIRMADO') {
      statusMsg(`Somente pedidos CONFIRMADO podem ser faturados (atual: ${pedidoAtual.status}).`, true);
      return;
    }
    const pedidoId = pedidoAtual.id;
    const qtdItens = (pedidoAtual.itens || []).length;
    const condInfo = condicoes.find((c) => c.id === pedidoAtual.condicaoPagamentoId);
    const qtdParcelas = Number(pedidoAtual.condicaoQuantidadeParcelas || condInfo?.quantidade_parcelas || 1);
    const nomeCond = pedidoAtual.condicaoPagamentoNome || condInfo?.nome || '—';
    const confirmado = window.confirm(
      `Confirma o faturamento do pedido ${pedidoAtual.codigoFormatado}?\n`
      + `Cliente: ${pedidoAtual.clienteNome || '—'}\n`
      + `Condição de pagamento: ${nomeCond} (${qtdParcelas} ${qtdParcelas === 1 ? 'parcela' : 'parcelas'})\n`
      + `Valor total: ${moeda(pedidoAtual.valorTotalCentavos)}\n`
      + `Itens: ${qtdItens}\n\n`
      + `O faturamento consumirá as reservas ativas e gerará o título no Contas a Receber.`
    );
    if (!confirmado) return;

    if (!operacaoIdFaturamento.has(pedidoId)) {
      operacaoIdFaturamento.set(pedidoId, crypto.randomUUID());
    }
    const operacaoId = operacaoIdFaturamento.get(pedidoId);

    operacaoEmAndamento = true;
    const btn = el('btnFaturarPed');
    btn.disabled = true;
    try {
      const res = await api(`/api/vendas/pedidos/${pedidoId}/faturar`, {
        method: 'POST',
        body: JSON.stringify({ operacaoId }),
      });
      operacaoIdFaturamento.delete(pedidoId);
      carregarPedidoNaTela(res.pedido);
      await carregarLista();
      statusMsg(
        res.repetida
          ? `Pedido ${res.pedido.codigoFormatado} já havia sido faturado (${res.contaReceber?.numero || ''}).`
          : `Pedido ${res.pedido.codigoFormatado} faturado com sucesso! Título ${res.contaReceber?.numero || ''} gerado.`
      );
    } catch (err) {
      if (err.ehErroRede) {
        await reconsultarPedidoAposFalha(pedidoId, 'faturar o pedido');
      } else {
        statusMsg(err.message, true);
      }
    } finally {
      operacaoEmAndamento = false;
      btn.disabled = false;
    }
  });

  el('formPedido').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const itens = [...el('tbodyItensPed').querySelectorAll('tr')].map((tr) => ({
        produtoId: tr.querySelector('.item-prod').value,
        quantidade: tr.querySelector('.item-qtd').value,
        valorUnitarioCentavos: paraCentavos(tr.querySelector('.item-unit').value),
        descontoCentavos: paraCentavos(tr.querySelector('.item-desc').value),
      }));
      const corpo = {
        operacaoId: crypto.randomUUID(),
        clienteId: el('pedClienteId').value,
        condicaoPagamentoId: el('pedCondicaoId').value,
        previsaoEntregaEm: el('pedPrevisao').value || null,
        descontoCentavos: paraCentavos(el('pedDesconto').value),
        observacoes: el('pedObservacoes').value,
        itens,
      };
      const id = el('pedidoId').value;
      const res = id
        ? await api(`/api/vendas/pedidos/${id}`, { method: 'PUT', body: JSON.stringify(corpo) })
        : await api('/api/vendas/pedidos', { method: 'POST', body: JSON.stringify(corpo) });
      carregarPedidoNaTela(res.pedido);
      await carregarLista();
      statusMsg(`Pedido ${res.pedido.codigoFormatado} salvo com sucesso.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  el('pedDesconto').addEventListener('input', recalcularTotais);
  el('btnAddItemPed').addEventListener('click', () => adicionarLinhaItem());
  el('btnNovoPedido').addEventListener('click', limparFormulario);
  el('btnImprimirPedido').addEventListener('click', () => window.print());
  el('btnAtualizarPed').addEventListener('click', () => carregarLista().catch((e) => statusMsg(e.message, true)));
  el('filtroStatusPed').addEventListener('change', () => carregarLista().catch((e) => statusMsg(e.message, true)));

  el('btnConfirmarPed').addEventListener('click', async () => {
    try {
      const res = await api(`/api/vendas/pedidos/${el('pedidoId').value}/confirmar`, { method: 'POST' });
      carregarPedidoNaTela(res.pedido);
      await carregarLista();
      statusMsg(`Pedido ${res.pedido.codigoFormatado} confirmado.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  el('btnCancelarPed').addEventListener('click', async () => {
    const justificativa = window.prompt('Informe a justificativa do cancelamento (mínimo 5 caracteres):');
    if (!justificativa) return;
    try {
      const res = await api(`/api/vendas/pedidos/${el('pedidoId').value}/cancelar`, {
        method: 'POST',
        body: JSON.stringify({ justificativa }),
      });
      carregarPedidoNaTela(res.pedido);
      await carregarLista();
      statusMsg(`Pedido ${res.pedido.codigoFormatado} cancelado.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  document.addEventListener('usuario-carregado', () => {
    if (pedidoAtual) renderizarReservas(pedidoAtual);
  });

  Promise.all([
    api('/api/clientes?status=ATIVO'),
    api('/api/cadastros/produtos?status=ATIVO'),
    api('/api/cadastros/condicoes-pagamento?status=ATIVA'),
    api('/api/estoque/depositos?ativos=1').catch(() => ({ depositos: [] })),
  ]).then(([c, p, cp, dep]) => {
    clientes = c.clientes || [];
    produtos = p.produtos || [];
    condicoes = cp.condicoes || [];
    depositos = dep.depositos || [];
    preencherSelect(el('pedClienteId'), clientes, (x) => `${x.codigoFormatado} - ${x.nomeSistema}`, 'Selecione o cliente...');
    preencherSelect(el('pedCondicaoId'), condicoes, (x) => x.nome, 'Selecione a condição...');
    limparFormulario();
    return carregarLista();
  }).catch((err) => statusMsg(err.message, true));
})();
