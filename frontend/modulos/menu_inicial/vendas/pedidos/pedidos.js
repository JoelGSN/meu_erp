(function () {
  const el = (id) => document.getElementById(id);
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  let clientes = [];
  let produtos = [];
  let condicoes = [];
  let depositos = [];
  let precosTabelados = new Map();
  let pedidoAtual = null;
  let orcamentoOrigem = null;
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

  function calcularSubtotalItens() {
    let subtotal = 0;
    for (const tr of el('tbodyItensPed').querySelectorAll('tr')) {
      const qtd = Number(String(tr.querySelector('.item-qtd').value || '0').replace(',', '.')) || 0;
      const unit = paraCentavos(tr.querySelector('.item-unit').value);
      const desc = paraCentavos(tr.querySelector('.item-desc').value);
      subtotal += Math.max(0, Math.round(qtd * unit) - desc);
    }
    return subtotal;
  }

  function recalcularTotais(atualizarPctGeral = true) {
    let subtotalBruto = 0;
    let subtotal = 0;
    let descItensTotal = 0;
    for (const tr of el('tbodyItensPed').querySelectorAll('tr')) {
      const qtd = Number(String(tr.querySelector('.item-qtd').value || '0').replace(',', '.')) || 0;
      const unit = paraCentavos(tr.querySelector('.item-unit').value);
      const desc = paraCentavos(tr.querySelector('.item-desc').value);
      const bruto = Math.round(qtd * unit);
      const total = Math.max(0, bruto - desc);
      const inpPct = tr.querySelector('.item-desc-pct');
      if (inpPct && document.activeElement !== inpPct) {
        inpPct.value = bruto > 0 ? ((desc / bruto) * 100).toFixed(2) : '0.00';
      }
      tr.querySelector('.item-total').textContent = moeda(total);
      subtotalBruto += bruto;
      subtotal += total;
      descItensTotal += Math.min(bruto, desc);
    }
    const descGeral = paraCentavos(el('pedDesconto').value);
    if (atualizarPctGeral && el('pedDescontoPct') && document.activeElement !== el('pedDescontoPct')) {
      el('pedDescontoPct').value = subtotal > 0 ? ((descGeral / subtotal) * 100).toFixed(2) : '0.00';
    }
    el('pedSubtotalTexto').textContent = moeda(subtotalBruto);
    el('pedDescontoTexto').textContent = moeda(descItensTotal + descGeral);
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
    tdQtd.appendChild(inpQtd);

    const tdEstoque = document.createElement('td');
    tdEstoque.className = 'sem-impressao';
    const spEstoque = document.createElement('span');
    spEstoque.className = 'campo-leitura item-estoque';
    tdEstoque.appendChild(spEstoque);

    const atualizarInfoEstoque = (prodId) => {
      const prod = produtos.find((x) => x.id === prodId);
      if (!prod) {
        spEstoque.textContent = '—';
        spEstoque.style.color = '';
        return;
      }
      const saldo = Number(prod.estoqueAtual ?? 0);
      const qtdReq = Number(String(inpQtd.value || '0').replace(',', '.')) || 0;
      const saldoFmt = Number.isInteger(saldo) ? String(saldo) : saldo.toFixed(2).replace('.', ',');
      spEstoque.textContent = `${saldoFmt} ${prod.unidadeMedida || ''}`.trim();
      spEstoque.style.color = saldo >= qtdReq && saldo > 0 ? '#34d399' : '#f87171';
      spEstoque.style.fontWeight = '600';
    };
    atualizarInfoEstoque(item?.produtoId || '');
    inpQtd.addEventListener('input', () => {
      atualizarInfoEstoque(sel.value);
      recalcularTotais();
    });

    const tdCusto = document.createElement('td');
    tdCusto.className = 'sem-impressao';
    const spCusto = document.createElement('span');
    spCusto.className = 'campo-leitura item-custo';
    tdCusto.appendChild(spCusto);

    const tdMargem = document.createElement('td');
    tdMargem.className = 'sem-impressao';
    const spMargem = document.createElement('span');
    spMargem.className = 'campo-leitura item-margem';
    tdMargem.appendChild(spMargem);

    const atualizarInfoMargem = (info) => {
      spCusto.textContent = info && info.custoBaseCentavos ? moeda(info.custoBaseCentavos) : '—';
      spMargem.textContent = info && info.margemPercentual !== null && info.margemPercentual !== undefined
        ? `${Number(info.margemPercentual).toFixed(2)}%`
        : '—';
    };
    atualizarInfoMargem(item?.produtoId ? precosTabelados.get(item.produtoId) : null);

    const tdUnit = document.createElement('td');
    const inpUnit = document.createElement('input');
    inpUnit.type = 'number'; inpUnit.className = 'item-unit'; inpUnit.min = '0'; inpUnit.step = '0.01'; inpUnit.required = true;
    inpUnit.readOnly = true;
    inpUnit.title = 'Preço tabelado (custo médio + margem). Para reduzir o valor, utilize o campo Desconto.';
    inpUnit.disabled = somenteLeitura;
    inpUnit.value = item ? (item.valorUnitarioCentavos / 100).toFixed(2) : '0.00';
    tdUnit.appendChild(inpUnit);

    sel.addEventListener('change', async () => {
      const prodId = sel.value;
      atualizarInfoEstoque(prodId);
      if (!prodId) {
        inpUnit.value = '0.00';
        atualizarInfoMargem(null);
        recalcularTotais();
        return;
      }
      let info = precosTabelados.get(prodId);
      if (!info) {
        try {
          const r = await api(`/api/cadastros/margens-lucro/${encodeURIComponent(prodId)}`);
          info = r.item;
          if (info) precosTabelados.set(prodId, info);
        } catch { info = null; }
      }
      atualizarInfoMargem(info);
      if (info && info.possuiMargem && info.precoVendaCentavos > 0) {
        inpUnit.value = (Number(info.precoVendaCentavos) / 100).toFixed(2);
        statusMsg('');
      } else {
        inpUnit.value = '0.00';
        statusMsg('Produto sem margem de lucro cadastrada. Cadastre na Tabela de Margem de Lucro antes de incluir.', true);
      }
      recalcularTotais();
    });

    const tdDescPct = document.createElement('td');
    const inpDescPct = document.createElement('input');
    inpDescPct.type = 'number'; inpDescPct.className = 'item-desc-pct'; inpDescPct.min = '0'; inpDescPct.max = '100'; inpDescPct.step = '0.01';
    inpDescPct.disabled = somenteLeitura;
    const brutoInit = item ? Math.round((Number(item.quantidade) || 0) * Number(item.valorUnitarioCentavos || 0)) : 0;
    inpDescPct.value = item && brutoInit > 0 ? ((Number(item.descontoCentavos || 0) / brutoInit) * 100).toFixed(2) : '0.00';
    tdDescPct.appendChild(inpDescPct);

    const tdDesc = document.createElement('td');
    const inpDesc = document.createElement('input');
    inpDesc.type = 'number'; inpDesc.className = 'item-desc'; inpDesc.min = '0'; inpDesc.step = '0.01';
    inpDesc.disabled = somenteLeitura;
    inpDesc.value = item ? (item.descontoCentavos / 100).toFixed(2) : '0.00';
    inpDescPct.addEventListener('input', () => {
      const qtd = Number(String(inpQtd.value || '0').replace(',', '.')) || 0;
      const unit = paraCentavos(inpUnit.value);
      const pct = Math.min(100, Math.max(0, Number(String(inpDescPct.value || '0').replace(',', '.')) || 0));
      const brutoReais = (qtd * unit) / 100;
      inpDesc.value = (brutoReais * (pct / 100)).toFixed(2);
      recalcularTotais();
    });
    inpDesc.addEventListener('input', () => recalcularTotais());
    tdDesc.appendChild(inpDesc);

    const tdTot = document.createElement('td');
    const spTot = document.createElement('span');
    spTot.className = 'campo-leitura item-total';
    spTot.textContent = moeda(0);
    tdTot.appendChild(spTot);

    const tdAc = document.createElement('td');
    tdAc.className = 'sem-impressao';
    const btnRem = document.createElement('button');
    btnRem.type = 'button'; btnRem.className = 'sec'; btnRem.textContent = 'Remover';
    btnRem.disabled = somenteLeitura;
    btnRem.addEventListener('click', () => {
      if (!somenteLeitura && el('tbodyItensPed').children.length > 1) { tr.remove(); recalcularTotais(); }
    });
    tdAc.appendChild(btnRem);

    tr.append(tdProd, tdQtd, tdEstoque, tdCusto, tdMargem, tdUnit, tdDescPct, tdDesc, tdTot, tdAc);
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
    if (el('pedDescontoPct')) el('pedDescontoPct').disabled = !editavel;
    el('pedObservacoes').disabled = !editavel;
    el('btnAddItemPed').disabled = !editavel;

    el('btnSalvarPed').hidden = Boolean(ped && st !== 'ABERTO');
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
    const temAtiva = lista.some((r) => r.status === 'ATIVA');
    const btnTodas = el('btnCancelarTodasReservasPed');
    if (btnTodas) btnTodas.hidden = !(podeLiberarPedido && temAtiva);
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
        btnLib.textContent = 'Cancelar Reserva';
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

  function ativarAba(aba) {
    const mapa = {
      form: { sec: el('painelFormularioPed'), btn: el('tabBtnPedForm') },
      lista: { sec: el('painelListaPed'), btn: el('tabBtnPedLista') },
      reservas: { sec: el('painelReservasPed'), btn: el('tabBtnPedReservas') },
      financeiro: { sec: el('painelFinanceiroPed'), btn: el('tabBtnPedFinanceiro') },
      historico: { sec: el('painelHistoricoPed'), btn: el('tabBtnPedHistorico') },
    };
    for (const [chave, obj] of Object.entries(mapa)) {
      const ativo = chave === aba;
      if (obj.sec) obj.sec.hidden = !ativo;
      if (obj.btn) obj.btn.classList.toggle('sec', !ativo);
    }
  }

  function formatarDetalhesHistoricoPed(dadosJson) {
    if (!dadosJson) return '—';
    try {
      const obj = typeof dadosJson === 'string' ? JSON.parse(dadosJson) : dadosJson;
      if (!obj || typeof obj !== 'object') return '—';
      const partes = [];
      if (obj.codigoFormatado) partes.push(`Código: ${obj.codigoFormatado}`);
      if (obj.justificativa) partes.push(`Justificativa: ${obj.justificativa}`);
      if (obj.contaReceberNumero) partes.push(`Título: ${obj.contaReceberNumero}`);
      if (obj.valorTotalCentavos !== undefined && obj.valorTotalCentavos !== null) {
        partes.push(`Total: ${moeda(obj.valorTotalCentavos)}`);
      }
      if (partes.length) return partes.join(' | ');
      return Object.entries(obj).map(([k, v]) => `${k}: ${v}`).join(' | ') || '—';
    } catch {
      return String(dadosJson);
    }
  }

  async function carregarHistoricoPedidos() {
    const tbody = el('tbodyHistoricoPed');
    if (!tbody) return;
    const params = new URLSearchParams();
    const tipoBusca = el('tipoBuscaHistoricoPed')?.value || '';
    const busca = el('buscaHistoricoPed')?.value.trim() || '';
    if (tipoBusca) params.set('tipoBusca', tipoBusca);
    if (busca) params.set('busca', busca);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const { historico } = await api(`/api/vendas/pedidos-historico${qs}`);
    tbody.replaceChildren();
    if (!historico || !historico.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 8;
      td.textContent = 'Nenhum registro encontrado no histórico de pedidos.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const h of historico) {
      const tr = document.createElement('tr');
      const cols = [
        h.criado_em ? String(h.criado_em).slice(0, 19).replace('T', ' ') : '—',
        h.codigoFormatado || '—',
        h.clienteCodigoFormatado || '—',
        h.cliente_nome || '—',
        h.evento || '—',
        formatarDetalhesHistoricoPed(h.dados_json),
        h.usuario_nome || 'Sistema',
        h.permissao_utilizada || '—',
      ];
      for (const c of cols) {
        const td = document.createElement('td');
        td.textContent = c;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }

  function limparFormulario() {
    pedidoAtual = null;
    orcamentoOrigem = null;
    el('formPedido').reset();
    el('pedidoId').value = '';
    el('tituloFormPed').textContent = 'Novo Pedido de Venda';
    el('tbodyItensPed').replaceChildren();
    adicionarLinhaItem();
    atualizarBotoesStatus(null);
    el('boxReservasPed').hidden = true;
    el('boxFinanceiroPed').hidden = true;
    if (el('msgSemReservasPed')) el('msgSemReservasPed').hidden = false;
    if (el('selPedidoReservaPed')) el('selPedidoReservaPed').value = '';
    if (el('msgSemFinanceiroPed')) el('msgSemFinanceiroPed').hidden = false;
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
    if (el('msgSemReservasPed')) el('msgSemReservasPed').hidden = !el('boxReservasPed').hidden;
    if (el('selPedidoReservaPed')) el('selPedidoReservaPed').value = ped.id || '';
    if (el('msgSemFinanceiroPed')) el('msgSemFinanceiroPed').hidden = !el('boxFinanceiroPed').hidden;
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
    (pedidos || []).forEach((p, idxGrupo) => {
      const classeGrupo = idxGrupo % 2 === 0 ? 'ped-grupo-par' : 'ped-grupo-impar';
      const itens = Array.isArray(p.itensResumo) && p.itensResumo.length
        ? p.itensResumo
        : [{ nomeProduto: '—', unidadeMedida: '', quantidadeMicros: 0, estoqueDisponivelMicros: 0, placeholder: true }];
      const span = itens.length;

      const tdCod = document.createElement('td'); tdCod.textContent = p.codigoFormatado; tdCod.rowSpan = span; tdCod.classList.add('ped-celula-fim');
      const tdOrg = document.createElement('td'); tdOrg.textContent = p.orcamentoCodigoFormatado || 'Direto'; tdOrg.rowSpan = span; tdOrg.classList.add('ped-celula-fim');
      const tdCli = document.createElement('td'); tdCli.textContent = p.clienteNome || ''; tdCli.rowSpan = span; tdCli.classList.add('ped-celula-fim');
      const tdCond = document.createElement('td'); tdCond.textContent = p.condicaoPagamentoNome || ''; tdCond.rowSpan = span; tdCond.classList.add('ped-celula-fim');
      const tdTot = document.createElement('td'); tdTot.textContent = moeda(p.valorTotalCentavos); tdTot.rowSpan = span; tdTot.classList.add('ped-celula-fim');
      const tdSt = document.createElement('td'); tdSt.rowSpan = span; tdSt.classList.add('ped-celula-fim');
      const sp = document.createElement('span');
      sp.className = `badge badge-${p.status}`;
      sp.textContent = p.status;
      tdSt.appendChild(sp);
      const tdFat = document.createElement('td');
      tdFat.textContent = p.contaReceberId ? 'Faturado' : '—';
      tdFat.rowSpan = span;
      tdFat.classList.add('ped-celula-fim');
      const tdUsrPed = document.createElement('td');
      tdUsrPed.textContent = p.criadoPorNome || '—';
      tdUsrPed.rowSpan = span;
      tdUsrPed.classList.add('ped-celula-fim');
      const tdUsrOrc = document.createElement('td');
      tdUsrOrc.textContent = p.orcamentoCriadoPorNome || '—';
      tdUsrOrc.rowSpan = span;
      tdUsrOrc.classList.add('ped-celula-fim');
      const tdAc = document.createElement('td');
      tdAc.rowSpan = span;
      tdAc.classList.add('ped-celula-fim');
      const wrapAc = document.createElement('div');
      wrapAc.className = 'acoes-tabela';
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'sec'; btn.textContent = 'Abrir';
      btn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/vendas/pedidos/${p.id}`);
          carregarPedidoNaTela(res.pedido);
          ativarAba('form');
          statusMsg('');
        } catch (err) { statusMsg(err.message, true); }
      });
      wrapAc.appendChild(btn);
      if (['ABERTO', 'CONFIRMADO'].includes(p.status)) {
        const btnFat = document.createElement('button');
        btnFat.type = 'button';
        btnFat.className = 'ok';
        btnFat.textContent = 'Faturar';
        btnFat.dataset.permissao = 'vendas.pedido.faturar';
        btnFat.addEventListener('click', () => abrirModalFaturarPed(p));
        wrapAc.appendChild(btnFat);
      }
      if (['ABERTO', 'CONFIRMADO'].includes(p.status)) {
        const btnCanc = document.createElement('button');
        btnCanc.type = 'button';
        btnCanc.className = 'warn';
        btnCanc.textContent = 'Cancelar';
        btnCanc.dataset.permissao = 'vendas.pedido.cancelar';
        btnCanc.addEventListener('click', () => abrirModalCancelarPed(p));
        wrapAc.appendChild(btnCanc);
      }
      if ((p.status === 'ABERTO' || p.status === 'CANCELADO') && !p.contaReceberId) {
        const btnExc = document.createElement('button');
        btnExc.type = 'button';
        btnExc.className = 'danger';
        btnExc.textContent = 'Excluir';
        btnExc.dataset.permissao = 'vendas.pedido.cancelar';
        btnExc.addEventListener('click', () => abrirModalExclusaoPed(p));
        wrapAc.appendChild(btnExc);
      }
      tdAc.appendChild(wrapAc);

      let flagAtivoIdx = -1;
      const linhasGrupo = [];

      itens.forEach((it, idxIt) => {
        const tr = document.createElement('tr');
        tr.classList.add(classeGrupo);
        if (idxIt === span - 1) tr.classList.add('ped-grupo-fim');

        const tdProd = document.createElement('td');
        const tdQtdPed = document.createElement('td');
        const podeEditarItem = !it.placeholder && ['ABERTO', 'CONFIRMADO'].includes(p.status) && temPermissao('vendas.pedido.criar');

        const renderizarCelulasItem = (emEdicao) => {
          tdProd.replaceChildren();
          tdQtdPed.replaceChildren();

          if (it.placeholder) {
            tdProd.textContent = '—';
            tdQtdPed.textContent = '—';
            return;
          }

          const wrapProd = document.createElement('div');
          wrapProd.style.display = 'flex';
          wrapProd.style.alignItems = 'center';
          wrapProd.style.gap = '8px';
          wrapProd.style.flexWrap = 'nowrap';

          let chk = null;
          if (podeEditarItem) {
            chk = document.createElement('input');
            chk.type = 'checkbox';
            chk.checked = emEdicao;
            chk.title = 'Marcar item para editar quantidade ou remover';
            chk.style.width = '15px';
            chk.style.height = '15px';
            chk.style.flexShrink = '0';
            chk.style.margin = '0';
            chk.style.cursor = 'pointer';
            chk.addEventListener('change', () => {
              if (chk.checked) {
                document.querySelectorAll('#tbodyListaPed input.flag-item-ped:checked').forEach((other) => {
                  if (other !== chk) other.click();
                });
                flagAtivoIdx = idxIt;
                renderizarCelulasItem(true);
              } else {
                if (flagAtivoIdx === idxIt) flagAtivoIdx = -1;
                renderizarCelulasItem(false);
              }
            });
            chk.className = 'flag-item-ped';
            wrapProd.appendChild(chk);
          }

          const spNome = document.createElement('span');
          spNome.textContent = `${it.nomeProduto}${it.unidadeMedida ? ` (${it.unidadeMedida})` : ''}`;
          wrapProd.appendChild(spNome);
          tdProd.appendChild(wrapProd);

          if (!emEdicao) {
            tdQtdPed.textContent = formatarQtdMicros(it.quantidadeMicros);
            return;
          }

          const wrapEdit = document.createElement('div');
          wrapEdit.style.display = 'flex';
          wrapEdit.style.alignItems = 'center';
          wrapEdit.style.gap = '6px';
          wrapEdit.style.flexWrap = 'wrap';

          const inpQtdEdit = document.createElement('input');
          inpQtdEdit.type = 'number';
          inpQtdEdit.min = '0.000001';
          inpQtdEdit.step = 'any';
          inpQtdEdit.value = formatarQtdMicros(it.quantidadeMicros);
          inpQtdEdit.style.width = '84px';
          inpQtdEdit.style.padding = '4px 6px';

          const btnSalvarIt = document.createElement('button');
          btnSalvarIt.type = 'button';
          btnSalvarIt.className = 'ok';
          btnSalvarIt.textContent = 'Salvar';
          btnSalvarIt.style.padding = '4px 8px';
          btnSalvarIt.style.fontSize = '0.78rem';

          const btnRemIt = document.createElement('button');
          btnRemIt.type = 'button';
          btnRemIt.className = 'danger';
          btnRemIt.textContent = 'Remover';
          btnRemIt.style.padding = '4px 8px';
          btnRemIt.style.fontSize = '0.78rem';

          const executarEdicaoItem = async (remover) => {
            const novaQtd = Number(String(inpQtdEdit.value || '0').replace(',', '.'));
            if (!remover && (!Number.isFinite(novaQtd) || novaQtd <= 0)) {
              statusListaMsg('Informe uma quantidade positiva para o item.', true);
              return;
            }
            btnSalvarIt.disabled = true;
            btnRemIt.disabled = true;
            if (chk) chk.disabled = true;
            try {
              const pedDet = (await api(`/api/vendas/pedidos/${encodeURIComponent(p.id)}`)).pedido;
              if (!['ABERTO', 'CONFIRMADO'].includes(pedDet.status)) {
                statusListaMsg(`Pedido ${pedDet.codigoFormatado} com status ${pedDet.status} não pode ser editado.`, true);
                await carregarLista();
                return;
              }
              const itensAtualizados = (pedDet.itens || [])
                .filter((x) => !(remover && x.id === it.id))
                .map((x) => ({
                  produtoId: x.produtoId,
                  quantidade: x.id === it.id ? String(novaQtd) : formatarQtdMicros(x.quantidadeMicros),
                  valorUnitarioCentavos: Number(x.valorUnitarioCentavos),
                  descontoCentavos: Number(x.descontoCentavos || 0),
                }));
              if (!itensAtualizados.length) {
                statusListaMsg('O pedido precisa ter pelo menos 1 item. Para remover tudo, cancele ou exclua o pedido.', true);
                return;
              }
              const res = await api(`/api/vendas/pedidos/${encodeURIComponent(p.id)}`, {
                method: 'PUT',
                body: JSON.stringify({
                  clienteId: pedDet.clienteId,
                  condicaoPagamentoId: pedDet.condicaoPagamentoId,
                  previsaoEntregaEm: pedDet.previsaoEntregaEm || null,
                  observacoes: pedDet.observacoes || null,
                  descontoCentavos: Number(pedDet.descontoCentavos || 0),
                  itens: itensAtualizados,
                }),
              });
              if (pedidoAtual?.id === p.id || el('pedidoId').value === p.id) {
                carregarPedidoNaTela(res.pedido);
              }
              await carregarLista();
              statusListaMsg(
                remover
                  ? `Item "${it.nomeProduto}" removido do pedido ${p.codigoFormatado}.`
                  : `Quantidade de "${it.nomeProduto}" atualizada no pedido ${p.codigoFormatado}.`
              );
            } catch (err) {
              statusListaMsg(err.message, true);
            } finally {
              btnSalvarIt.disabled = false;
              btnRemIt.disabled = false;
              if (chk) chk.disabled = false;
            }
          };

          btnSalvarIt.addEventListener('click', () => executarEdicaoItem(false));
          btnRemIt.addEventListener('click', () => executarEdicaoItem(true));

          wrapEdit.append(inpQtdEdit, btnSalvarIt, btnRemIt);
          tdQtdPed.appendChild(wrapEdit);
        };

        renderizarCelulasItem(false);
        linhasGrupo.push(tr);

        const tdDisp = document.createElement('td');
        if (it.placeholder) {
          tdDisp.textContent = '—';
        } else {
          tdDisp.textContent = formatarQtdMicros(it.estoqueDisponivelMicros);
          if (!['FATURADO', 'CANCELADO'].includes(p.status)) {
            const suficiente = Number(it.estoqueDisponivelMicros || 0) >= Number(it.quantidadeMicros || 0);
            tdDisp.style.color = suficiente ? '#34d399' : '#f87171';
            tdDisp.style.fontWeight = '600';
          }
        }

        if (idxIt === 0) {
          tr.append(tdCod, tdOrg, tdCli, tdProd, tdQtdPed, tdDisp, tdCond, tdTot, tdSt, tdFat, tdUsrPed, tdUsrOrc, tdAc);
        } else {
          tr.append(tdProd, tdQtdPed, tdDisp);
        }
        tbody.appendChild(tr);
      });
    });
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
      const msgOk = res.repetida ? 'Reserva já estava cancelada.' : 'Reserva cancelada com sucesso.';
      statusReservasMsg(msgOk);
      statusMsg(msgOk);
    } catch (err) {
      if (err.ehErroRede) {
        await reconsultarPedidoAposFalha(pedidoId, 'liberar reserva');
      } else {
        statusReservasMsg(err.message, true);
        statusMsg(err.message, true);
      }
    } finally {
      operacaoEmAndamento = false;
    }
  }

  function statusReservasMsg(msg, erro = false) {
    const n = el('statusReservasPed');
    if (!n) return;
    n.textContent = msg || '';
    n.classList.toggle('status-erro', Boolean(erro));
  }

  el('btnAtualizarReservasPed').addEventListener('click', atualizarReservasDoPedidoAtual);

  el('btnCancelarTodasReservasPed')?.addEventListener('click', async () => {
    if (operacaoEmAndamento || !pedidoAtual?.id) return;
    const ativas = (pedidoAtual.reservas || []).filter((r) => r.status === 'ATIVA');
    if (!ativas.length) return;
    operacaoEmAndamento = true;
    const btn = el('btnCancelarTodasReservasPed');
    if (btn) btn.disabled = true;
    statusReservasMsg('Cancelando reservas...');
    try {
      for (const r of ativas) {
        await api(`/api/vendas/pedidos/${pedidoAtual.id}/reservas/${r.id}/liberar`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
      }
      await atualizarReservasDoPedidoAtual();
      statusReservasMsg(`${ativas.length} reserva(s) cancelada(s) com sucesso.`);
      statusMsg(`${ativas.length} reserva(s) cancelada(s) com sucesso.`);
    } catch (err) {
      statusReservasMsg(err.message, true);
      statusMsg(err.message, true);
    } finally {
      operacaoEmAndamento = false;
      if (btn) btn.disabled = false;
    }
  });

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
      const itens = [...el('tbodyItensPed').querySelectorAll('tr')].map((tr) => {
        const produtoId = tr.querySelector('.item-prod').value;
        const info = precosTabelados.get(produtoId);
        if (produtoId && (!info || !info.possuiMargem)) {
          throw new Error('Todos os produtos do pedido devem possuir margem de lucro cadastrada na Tabela de Margem de Lucro.');
        }
        return {
          produtoId,
          quantidade: tr.querySelector('.item-qtd').value,
          valorUnitarioCentavos: paraCentavos(tr.querySelector('.item-unit').value),
          descontoCentavos: paraCentavos(tr.querySelector('.item-desc').value),
        };
      });
      const previsaoEntregaEm = String(el('pedPrevisao').value || '').trim();
      if (!previsaoEntregaEm) {
        throw new Error('Informe a Previsão de Entrega antes de salvar o pedido.');
      }
      const corpo = {
        operacaoId: crypto.randomUUID(),
        clienteId: el('pedClienteId').value,
        condicaoPagamentoId: el('pedCondicaoId').value,
        previsaoEntregaEm,
        descontoCentavos: paraCentavos(el('pedDesconto').value),
        observacoes: el('pedObservacoes').value,
        itens,
      };
      const id = el('pedidoId').value;
      const mesmoOrcamentoSemAlteracao = Boolean(
        !id
        && orcamentoOrigem?.id
        && orcamentoOrigem.status === 'APROVADO'
        && corpo.clienteId === orcamentoOrigem.clienteId
        && corpo.descontoCentavos === Number(orcamentoOrigem.descontoCentavos || 0)
        && String(corpo.observacoes || '') === String(orcamentoOrigem.observacoes || '')
        && corpo.itens.length === (orcamentoOrigem.itens || []).length
        && corpo.itens.every((it, idx) => {
          const orig = orcamentoOrigem.itens[idx];
          return orig
            && it.produtoId === orig.produtoId
            && String(it.quantidade) === String(orig.quantidade)
            && it.descontoCentavos === Number(orig.descontoCentavos || 0);
        })
      );
      const res = id
        ? await api(`/api/vendas/pedidos/${id}`, { method: 'PUT', body: JSON.stringify(corpo) })
        : (mesmoOrcamentoSemAlteracao
          ? await api(`/api/vendas/orcamentos/${encodeURIComponent(orcamentoOrigem.id)}/converter`, {
              method: 'POST',
              body: JSON.stringify({
                operacaoId: corpo.operacaoId,
                condicaoPagamentoId: corpo.condicaoPagamentoId,
                previsaoEntregaEm: corpo.previsaoEntregaEm,
              }),
            })
          : await api('/api/vendas/pedidos', { method: 'POST', body: JSON.stringify(corpo) }));
      orcamentoOrigem = null;
      carregarPedidoNaTela(res.pedido);
      await carregarLista();
      statusMsg(`Pedido ${res.pedido.codigoFormatado} salvo com sucesso.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  el('pedDesconto').addEventListener('input', () => recalcularTotais(true));
  el('pedDescontoPct')?.addEventListener('input', () => {
    const subtotal = calcularSubtotalItens();
    const pct = Math.min(100, Math.max(0, Number(String(el('pedDescontoPct').value || '0').replace(',', '.')) || 0));
    el('pedDesconto').value = ((subtotal / 100) * (pct / 100)).toFixed(2);
    recalcularTotais(false);
  });
  el('btnAddItemPed').addEventListener('click', () => adicionarLinhaItem());
  let pedidoExclusaoPendente = null;

  function statusListaMsg(msg, erro = false) {
    const n = el('statusListaPed');
    if (!n) return;
    n.textContent = msg || '';
    n.classList.toggle('status-erro', Boolean(erro));
  }

  function abrirModalExclusaoPed(p) {
    pedidoExclusaoPendente = p;
    el('pedResumoExclusao').textContent = `Deseja excluir permanentemente o pedido ${p.codigoFormatado} (${p.clienteNome || 'Cliente'})?`;
    const st = el('statusDlgExclusaoPed');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    el('dlgConfirmarExclusaoPed').showModal();
  }

  el('btnCancelarExclusaoPed')?.addEventListener('click', () => {
    pedidoExclusaoPendente = null;
    el('dlgConfirmarExclusaoPed')?.close();
  });

  el('btnConfirmarExclusaoPed')?.addEventListener('click', async () => {
    if (!pedidoExclusaoPendente) return;
    const ped = pedidoExclusaoPendente;
    const btn = el('btnConfirmarExclusaoPed');
    btn.disabled = true;
    try {
      await api(`/api/vendas/pedidos/${encodeURIComponent(ped.id)}`, { method: 'DELETE' });
      pedidoExclusaoPendente = null;
      el('dlgConfirmarExclusaoPed').close();
      if (el('pedidoId').value === ped.id) limparFormulario();
      await carregarLista();
      statusListaMsg(`Pedido ${ped.codigoFormatado} excluído com sucesso.`);
    } catch (err) {
      const st = el('statusDlgExclusaoPed');
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    } finally {
      btn.disabled = false;
    }
  });

  let pedidoFaturarPendente = null;

  function abrirModalFaturarPed(ped) {
    if (!ped?.id) return;
    if (!ped.previsaoEntregaEm) {
      statusListaMsg(`Pedido ${ped.codigoFormatado} sem Previsão de Entrega. Clique em Abrir e preencha a data antes de faturar.`, true);
      return;
    }
    if (!depositos.length) {
      statusListaMsg('Nenhum depósito ativo encontrado para reservar o estoque.', true);
      return;
    }
    pedidoFaturarPendente = ped;
    el('pedResumoFaturar').textContent = `${ped.codigoFormatado} — ${ped.clienteNome || ''} (${moeda(ped.valorTotalCentavos)})`;
    preencherSelect(
      el('pedDepositoFaturar'),
      depositos,
      (d) => `${d.codigo ? `${d.codigo} - ` : ''}${d.nome}`,
      depositos.length === 1 ? null : 'Selecione o depósito...'
    );
    if (depositos.length === 1) {
      el('pedDepositoFaturar').value = depositos[0].id;
    } else if (ped.depositoId) {
      el('pedDepositoFaturar').value = ped.depositoId;
    }
    el('boxDepositoFaturar').hidden = depositos.length === 1;
    const st = el('statusDlgFaturarPed');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    el('dlgFaturarPed').showModal();
  }

  el('btnCancelarFaturarPed')?.addEventListener('click', () => {
    pedidoFaturarPendente = null;
    el('dlgFaturarPed')?.close();
  });

  el('btnConfirmarFaturarPed')?.addEventListener('click', async () => {
    const pedLista = pedidoFaturarPendente;
    if (operacaoEmAndamento || !pedLista?.id) return;
    const depositoId = el('pedDepositoFaturar')?.value;
    const stDlg = el('statusDlgFaturarPed');
    if (!depositoId) {
      if (stDlg) { stDlg.textContent = 'Selecione o depósito para reservar o estoque.'; stDlg.classList.add('status-erro'); }
      return;
    }
    if (stDlg) { stDlg.textContent = ''; stDlg.classList.remove('status-erro'); }

    const pedidoId = pedLista.id;
    if (!operacaoIdFaturamento.has(pedidoId)) {
      operacaoIdFaturamento.set(pedidoId, crypto.randomUUID());
    }
    const operacaoId = operacaoIdFaturamento.get(pedidoId);

    operacaoEmAndamento = true;
    const btn = el('btnConfirmarFaturarPed');
    btn.disabled = true;
    try {
      let pedDet = (await api(`/api/vendas/pedidos/${encodeURIComponent(pedidoId)}`)).pedido;
      if (pedDet.status === 'ABERTO') {
        pedDet = (await api(`/api/vendas/pedidos/${encodeURIComponent(pedidoId)}/confirmar`, { method: 'POST' })).pedido;
      }
      for (const it of pedDet.itens || []) {
        const solicitada = Math.round(Number(it.quantidadeMicros || 0));
        const comprometido = (pedDet.reservas || [])
          .filter((r) => r.pedidoItemId === it.id && ['ATIVA', 'CONSUMIDA'].includes(r.status))
          .reduce((s, r) => s + Math.round(Number(r.quantidadeMicros || 0)), 0);
        const pendenteMicros = Math.max(0, solicitada - comprometido);
        if (pendenteMicros > 0) {
          await api(`/api/vendas/pedidos/${encodeURIComponent(pedidoId)}/reservas`, {
            method: 'POST',
            body: JSON.stringify({
              pedidoItemId: it.id,
              depositoId,
              quantidade: formatarQtdMicros(pendenteMicros),
            }),
          });
        }
      }
      const res = await api(`/api/vendas/pedidos/${encodeURIComponent(pedidoId)}/faturar`, {
        method: 'POST',
        body: JSON.stringify({ operacaoId }),
      });
      operacaoIdFaturamento.delete(pedidoId);
      pedidoFaturarPendente = null;
      el('dlgFaturarPed').close();
      if (pedidoAtual?.id === pedidoId || el('pedidoId').value === pedidoId) {
        carregarPedidoNaTela(res.pedido);
      }
      await carregarLista();
      statusListaMsg(
        res.repetida
          ? `Pedido ${res.pedido.codigoFormatado} já havia sido faturado (${res.contaReceber?.numero || ''}).`
          : `Pedido ${res.pedido.codigoFormatado} faturado com sucesso! Título ${res.contaReceber?.numero || ''} gerado.`
      );
    } catch (err) {
      if (err.ehErroRede) {
        await reconsultarPedidoAposFalha(pedidoId, 'faturar o pedido');
      }
      if (stDlg) { stDlg.textContent = err.message; stDlg.classList.add('status-erro'); }
    } finally {
      operacaoEmAndamento = false;
      btn.disabled = false;
    }
  });

  el('btnNovoPedido').addEventListener('click', () => {
    limparFormulario();
    ativarAba('form');
  });
  async function carregarPedidosParaReserva() {
    const sel = el('selPedidoReservaPed');
    if (!sel) return;
    const { pedidos } = await api('/api/vendas/pedidos?limite=200');
    const ordemStatus = { CONFIRMADO: 0, ABERTO: 1, FATURADO: 2 };
    const elegiveis = (pedidos || [])
      .filter((p) => ['CONFIRMADO', 'ABERTO', 'FATURADO'].includes(p.status))
      .sort((a, b) => (ordemStatus[a.status] ?? 9) - (ordemStatus[b.status] ?? 9) || Number(b.codigo) - Number(a.codigo));
    preencherSelect(
      sel,
      elegiveis,
      (p) => `${p.codigoFormatado} — ${p.clienteNome || ''} (${p.status})`,
      elegiveis.length ? 'Selecione um pedido confirmado para reservar...' : 'Nenhum pedido confirmado disponível'
    );
    if (pedidoAtual?.id && elegiveis.some((p) => p.id === pedidoAtual.id)) {
      sel.value = pedidoAtual.id;
    }
    const qtdConfirmados = elegiveis.filter((p) => p.status === 'CONFIRMADO').length;
    const msgEl = el('msgSemReservasPed');
    if (msgEl && !pedidoAtual) {
      msgEl.textContent = qtdConfirmados > 0
        ? `Há ${qtdConfirmados} pedido(s) confirmado(s) disponível(is). Selecione um pedido acima para gerenciar as reservas de estoque.`
        : 'Selecione um pedido acima (ou abra um pedido em "Pedidos Registrados") para gerenciar as reservas de estoque.';
    }
  }

  el('tabBtnPedForm')?.addEventListener('click', () => ativarAba('form'));
  el('tabBtnPedLista')?.addEventListener('click', () => ativarAba('lista'));
  el('tabBtnPedReservas')?.addEventListener('click', () => {
    ativarAba('reservas');
    carregarPedidosParaReserva().catch((err) => statusReservasMsg(err.message, true));
  });
  el('selPedidoReservaPed')?.addEventListener('change', async () => {
    const id = el('selPedidoReservaPed').value;
    if (!id) return;
    try {
      const res = await api(`/api/vendas/pedidos/${encodeURIComponent(id)}`);
      carregarPedidoNaTela(res.pedido);
      statusReservasMsg('');
    } catch (err) {
      statusReservasMsg(err.message, true);
    }
  });
  el('btnAtualizarPedidosReserva')?.addEventListener('click', () => {
    carregarPedidosParaReserva().catch((err) => statusReservasMsg(err.message, true));
  });
  let cachePedidosFin = [];

  function abrirModalFinanceiroPed(ped) {
    if (!ped || !ped.contaReceber) return;
    const cr = ped.contaReceber;
    const hojeIso = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

    el('dlgFinTituloCabecalho').textContent = `Financeiro — ${ped.codigoFormatado} (${cr.numero || cr.id})`;
    el('dlgFinTituloNumero').textContent = cr.numero || cr.id;
    el('dlgFinTituloStatus').textContent = cr.status || '—';
    el('dlgFinTituloValor').textContent = moeda(cr.valorReconhecidoCentavos);
    el('dlgFinTituloEmissao').textContent = formatarDataBr(cr.dataEmissao);

    el('dlgFinPedCodigo').textContent = ped.codigoFormatado || '—';
    el('dlgFinPedCliente').textContent = `${ped.clienteCodigo ? `${ped.clienteCodigo} - ` : ''}${ped.clienteNome || '—'}`;
    el('dlgFinPedVendedor').textContent = ped.criadoPorNome || '—';
    el('dlgFinPedCondicao').textContent = ped.condicaoPagamentoNome || '—';
    el('dlgFinPedEntrega').textContent = formatarDataBr(ped.previsaoEntregaEm);

    const tbItens = el('tbodyDlgFinItensPed');
    tbItens.replaceChildren();
    for (const it of ped.itens || []) {
      const tr = document.createElement('tr');
      const tdP = document.createElement('td'); tdP.textContent = `${it.codigoProduto ? `${it.codigoProduto} - ` : ''}${it.nomeProduto} (${it.unidadeMedida || 'UN'})`;
      const tdQ = document.createElement('td'); tdQ.textContent = formatarQtdMicros(it.quantidadeMicros);
      const tdU = document.createElement('td'); tdU.textContent = moeda(it.valorUnitarioCentavos);
      const tdD = document.createElement('td'); tdD.textContent = moeda(it.descontoCentavos || 0);
      const tdT = document.createElement('td'); tdT.textContent = moeda(it.totalCentavos);
      tr.append(tdP, tdQ, tdU, tdD, tdT);
      tbItens.appendChild(tr);
    }

    const tbParc = el('tbodyDlgFinParcelas');
    tbParc.replaceChildren();
    let totalVencido = 0;
    const parcelas = Array.isArray(cr.parcelas) ? cr.parcelas : [];
    for (const parc of parcelas) {
      const saldo = Number(parc.saldoCentavos || 0);
      const vencida = saldo > 0 && parc.status !== 'QUITADA' && parc.status !== 'CANCELADA'
        && ((parc.vencimento && parc.vencimento < hojeIso) || parc.status === 'VENCIDA');
      if (vencida) totalVencido += saldo;

      const tr = document.createElement('tr');
      if (vencida) tr.style.background = 'rgba(239, 68, 68, 0.14)';
      const tdNum = document.createElement('td'); tdNum.textContent = `${parc.numero}/${parc.totalParcelas}`;
      const tdVenc = document.createElement('td'); tdVenc.textContent = formatarDataBr(parc.vencimento);
      if (vencida) { tdVenc.style.color = '#f87171'; tdVenc.style.fontWeight = '700'; }
      const tdOrig = document.createElement('td'); tdOrig.textContent = moeda(parc.valorOriginalCentavos);
      const tdRec = document.createElement('td'); tdRec.textContent = moeda(parc.recebidoCentavos);
      const tdSal = document.createElement('td'); tdSal.textContent = moeda(saldo);
      const tdSt = document.createElement('td');
      const sp = document.createElement('span');
      sp.className = vencida ? 'badge badge-CANCELADO' : `badge badge-${parc.status}`;
      sp.textContent = vencida ? 'VENCIDA' : parc.status;
      tdSt.appendChild(sp);
      tr.append(tdNum, tdVenc, tdOrig, tdRec, tdSal, tdSt);
      tbParc.appendChild(tr);
    }
    el('dlgFinTotalVencido').textContent = moeda(totalVencido);
    el('dlgFinTotalVencido').style.color = totalVencido > 0 ? '#f87171' : '#34d399';
    el('dlgFinanceiroPed').showModal();
  }

  el('btnFecharDlgFinPed')?.addEventListener('click', () => el('dlgFinanceiroPed')?.close());

  function renderizarTabelaPedidosFinanceiro() {
    const tb = el('tbodyPedidosFin');
    if (!tb) return;
    const vendedorSel = el('filtroVendedorFin')?.value || '';
    const filtrados = cachePedidosFin
      .filter((p) => !vendedorSel || (p.criadoPorNome || '') === vendedorSel)
      .slice()
      .sort((a, b) => (a.proximoVencimento || '9999-12-31').localeCompare(b.proximoVencimento || '9999-12-31') || Number(b.codigo) - Number(a.codigo));

    tb.replaceChildren();
    if (!filtrados.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 8;
      td.textContent = 'Nenhum pedido faturado encontrado para os filtros selecionados.';
      tr.appendChild(td);
      tb.appendChild(tr);
      return;
    }
    for (const p of filtrados) {
      const tr = document.createElement('tr');
      if (p.possuiVencido) tr.style.background = 'rgba(239, 68, 68, 0.10)';
      const tdCod = document.createElement('td'); tdCod.textContent = p.codigoFormatado;
      const tdCli = document.createElement('td'); tdCli.textContent = p.clienteNome || '';
      const tdVend = document.createElement('td'); tdVend.textContent = p.criadoPorNome || '—';
      const tdCond = document.createElement('td'); tdCond.textContent = p.condicaoPagamentoNome || '';
      const tdVenc = document.createElement('td');
      tdVenc.textContent = p.proximoVencimento ? formatarDataBr(p.proximoVencimento) : 'Quitado';
      if (p.possuiVencido) {
        const spV = document.createElement('span');
        spV.className = 'badge badge-CANCELADO';
        spV.style.marginLeft = '6px';
        spV.textContent = 'VENCIDO';
        tdVenc.appendChild(spV);
      }
      const tdTot = document.createElement('td'); tdTot.textContent = moeda(p.valorTotalCentavos);
      const tdSt = document.createElement('td');
      const sp = document.createElement('span');
      sp.className = `badge badge-${p.status}`;
      sp.textContent = p.status;
      tdSt.appendChild(sp);
      const tdAc = document.createElement('td');
      const btnVer = document.createElement('button');
      btnVer.type = 'button';
      btnVer.className = 'sec';
      btnVer.textContent = 'Ver Parcelas';
      btnVer.addEventListener('click', async () => {
        btnVer.disabled = true;
        try {
          const res = await api(`/api/vendas/pedidos/${encodeURIComponent(p.id)}`);
          carregarPedidoNaTela(res.pedido);
          abrirModalFinanceiroPed(res.pedido);
        } catch (err) {
          const st = el('statusPedidosFin');
          if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
        } finally {
          btnVer.disabled = false;
        }
      });
      tdAc.appendChild(btnVer);
      tr.append(tdCod, tdCli, tdVend, tdCond, tdVenc, tdTot, tdSt, tdAc);
      tb.appendChild(tr);
    }
  }

  async function carregarPedidosFinanceiro() {
    const st = el('statusPedidosFin');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    const q = el('buscaPedidosFin')?.value?.trim() || '';
    const params = new URLSearchParams({ status: 'FATURADO', limite: '200' });
    if (q) params.set('q', q);
    const { pedidos } = await api(`/api/vendas/pedidos?${params.toString()}`);
    cachePedidosFin = pedidos || [];

    const selVend = el('filtroVendedorFin');
    if (selVend) {
      const anterior = selVend.value;
      const vendedores = [...new Set(cachePedidosFin.map((p) => p.criadoPorNome).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      preencherSelect(selVend, vendedores, (v) => v, 'Todos os vendedores');
      if (anterior && vendedores.includes(anterior)) selVend.value = anterior;
    }

    renderizarTabelaPedidosFinanceiro();
  }

  el('filtroVendedorFin')?.addEventListener('change', () => renderizarTabelaPedidosFinanceiro());

  el('tabBtnPedFinanceiro')?.addEventListener('click', () => {
    ativarAba('financeiro');
    carregarPedidosFinanceiro().catch((err) => {
      const st = el('statusPedidosFin');
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    });
  });
  el('btnAtualizarPedidosFin')?.addEventListener('click', () => {
    carregarPedidosFinanceiro().catch((err) => {
      const st = el('statusPedidosFin');
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    });
  });
  el('buscaPedidosFin')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      carregarPedidosFinanceiro().catch((err) => {
        const st = el('statusPedidosFin');
        if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
      });
    }
  });
  el('tabBtnPedHistorico')?.addEventListener('click', () => {
    ativarAba('historico');
    carregarHistoricoPedidos().catch((e) => {
      const st = el('statusHistoricoPed');
      if (st) { st.textContent = e.message; st.classList.add('status-erro'); }
    });
  });
  el('btnFiltrarHistoricoPed')?.addEventListener('click', () => {
    carregarHistoricoPedidos().catch((e) => {
      const st = el('statusHistoricoPed');
      if (st) { st.textContent = e.message; st.classList.add('status-erro'); }
    });
  });
  el('btnLimparHistoricoPed')?.addEventListener('click', () => {
    if (el('tipoBuscaHistoricoPed')) el('tipoBuscaHistoricoPed').value = '';
    if (el('buscaHistoricoPed')) el('buscaHistoricoPed').value = '';
    carregarHistoricoPedidos().catch((e) => {
      const st = el('statusHistoricoPed');
      if (st) { st.textContent = e.message; st.classList.add('status-erro'); }
    });
  });
  el('btnImprimirPedido').addEventListener('click', () => window.print());
  el('btnAtualizarPed').addEventListener('click', () => carregarLista().catch((e) => statusMsg(e.message, true)));
  el('filtroStatusPed').addEventListener('change', () => carregarLista().catch((e) => statusMsg(e.message, true)));

  let pedidoCancelamentoPendente = null;

  function abrirModalCancelarPed(p) {
    pedidoCancelamentoPendente = p;
    el('pedResumoCancelar').textContent = `Cancelar pedido ${p.codigoFormatado} (${p.clienteNome || 'Cliente'})?`;
    el('pedJustificativaCancelar').value = '';
    const st = el('statusDlgCancelarPed');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    el('dlgCancelarPed').showModal();
    el('pedJustificativaCancelar').focus();
  }

  el('btnFecharDlgCancelarPed')?.addEventListener('click', () => {
    pedidoCancelamentoPendente = null;
    el('dlgCancelarPed')?.close();
  });

  el('formCancelarPedDlg')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!pedidoCancelamentoPendente) return;
    const justificativa = String(el('pedJustificativaCancelar').value || '').trim();
    if (justificativa.length < 5) {
      const st = el('statusDlgCancelarPed');
      if (st) { st.textContent = 'Informe uma justificativa com pelo menos 5 caracteres.'; st.classList.add('status-erro'); }
      return;
    }
    const btn = el('btnConfirmarCancelarPed');
    btn.disabled = true;
    try {
      const ped = pedidoCancelamentoPendente;
      const res = await api(`/api/vendas/pedidos/${encodeURIComponent(ped.id)}/cancelar`, {
        method: 'POST',
        body: JSON.stringify({ justificativa }),
      });
      pedidoCancelamentoPendente = null;
      el('dlgCancelarPed').close();
      if (pedidoAtual?.id === ped.id || el('pedidoId').value === ped.id) {
        carregarPedidoNaTela(res.pedido);
      }
      await carregarLista();
      statusListaMsg(`Pedido ${res.pedido.codigoFormatado} cancelado.`);
      statusMsg(`Pedido ${res.pedido.codigoFormatado} cancelado.`);
    } catch (err) {
      const st = el('statusDlgCancelarPed');
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    } finally {
      btn.disabled = false;
    }
  });

  el('btnCancelarPed').addEventListener('click', () => {
    if (!pedidoAtual?.id) return;
    abrirModalCancelarPed(pedidoAtual);
  });

  document.addEventListener('usuario-carregado', () => {
    if (pedidoAtual) renderizarReservas(pedidoAtual);
  });

  Promise.all([
    api('/api/clientes?status=ATIVO'),
    api('/api/cadastros/produtos?status=ATIVO'),
    api('/api/cadastros/condicoes-pagamento?status=ATIVA'),
    api('/api/estoque/depositos?ativos=1').catch(() => ({ depositos: [] })),
    api('/api/cadastros/margens-lucro').catch(() => ({ itens: [] })),
  ]).then(([c, p, cp, dep, ml]) => {
    clientes = c.clientes || [];
    produtos = p.produtos || [];
    condicoes = cp.condicoes || [];
    depositos = dep.depositos || [];
    precosTabelados = new Map((ml.itens || []).map((it) => [it.produtoId, it]));
    preencherSelect(el('pedClienteId'), clientes, (x) => `${x.codigoFormatado} - ${x.nomeSistema}`, 'Selecione o cliente...');
    preencherSelect(el('pedCondicaoId'), condicoes, (x) => x.nome, 'Selecione a condição...');
    limparFormulario();
    ativarAba('form');
    const qp = new URLSearchParams(window.location.search);
    const orcIdParam = qp.get('orcamentoId');
    const pedIdParam = qp.get('pedidoId');
    const tarefas = [carregarLista(), carregarHistoricoPedidos().catch(() => { })];
    if (pedIdParam) {
      tarefas.push(
        api(`/api/vendas/pedidos/${encodeURIComponent(pedIdParam)}`)
          .then((r) => carregarPedidoNaTela(r.pedido))
          .catch((e) => statusMsg(e.message, true))
      );
    } else if (orcIdParam) {
      tarefas.push(
        api(`/api/vendas/orcamentos/${encodeURIComponent(orcIdParam)}`)
          .then((r) => {
            const orc = r.orcamento;
            if (!orc) return;
            orcamentoOrigem = orc;
            el('tituloFormPed').textContent = `Concluir Venda — Orçamento ${orc.codigoFormatado}`;
            el('pedClienteId').value = orc.clienteId;
            el('pedDesconto').value = (Number(orc.descontoCentavos || 0) / 100).toFixed(2);
            el('pedObservacoes').value = orc.observacoes || '';
            el('tbodyItensPed').replaceChildren();
            for (const it of orc.itens || []) adicionarLinhaItem(it, false);
            recalcularTotais(true);
            statusMsg(`Orçamento ${orc.codigoFormatado} carregado. Selecione a Condição de Pagamento e salve o pedido para concluir.`);
          })
          .catch((e) => statusMsg(e.message, true))
      );
    }
    return Promise.all(tarefas);
  }).catch((err) => statusMsg(err.message, true));
})();
