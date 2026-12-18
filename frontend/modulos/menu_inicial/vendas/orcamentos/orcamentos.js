(function () {
  const el = (id) => document.getElementById(id);
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  let clientes = [];
  let produtos = [];
  let condicoes = [];
  let precosTabelados = new Map();
  let orcamentoAtual = null;

  function moeda(centavos) {
    return (Number(centavos || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function fmtDataBr(iso) {
    const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || '—');
  }
  function paraCentavos(valorStr) {
    const n = Number(String(valorStr || '0').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  }
  function statusMsg(msg, erro = false) {
    const p = el('statusOrcamento');
    p.textContent = msg || '';
    p.classList.toggle('status-erro', Boolean(erro));
  }

  async function api(caminho, opcoes = {}) {
    const headers = { ...(opcoes.headers || {}) };
    if (opcoes.body) headers['Content-Type'] = 'application/json';
    const token = sessionStorage.getItem(CHAVE_SESSAO) || '';
    if (token) headers['x-session-token'] = token;
    const resp = await fetch(caminho, { ...opcoes, headers });
    const dados = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) window.location.replace('/login.html');
      throw new Error(dados.error || 'Erro ao processar solicitação.');
    }
    return dados;
  }

  function preencherSelect(selectEl, lista, textoFn, placeholder) {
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
    for (const tr of el('tbodyItensOrc').querySelectorAll('tr')) {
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
    for (const tr of el('tbodyItensOrc').querySelectorAll('tr')) {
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
    const descGeral = paraCentavos(el('orcDesconto').value);
    if (atualizarPctGeral && el('orcDescontoPct') && document.activeElement !== el('orcDescontoPct')) {
      el('orcDescontoPct').value = subtotal > 0 ? ((descGeral / subtotal) * 100).toFixed(2) : '0.00';
    }
    el('orcSubtotalTexto').textContent = moeda(subtotalBruto);
    el('orcDescontoTexto').textContent = moeda(descItensTotal + descGeral);
    el('orcTotalTexto').textContent = moeda(Math.max(0, subtotal - descGeral));
  }

  function adicionarLinhaItem(item = null) {
    const tr = document.createElement('tr');

    const tdProd = document.createElement('td');
    const sel = document.createElement('select');
    sel.className = 'item-prod';
    sel.required = true;
    preencherSelect(sel, produtos, (p) => `${p.codigoFormatado || ''} - ${p.nome} (${p.unidadeMedida})`, 'Selecione...');
    if (item?.produtoId) sel.value = item.produtoId;
    tdProd.appendChild(sel);

    const tdQtd = document.createElement('td');
    const inpQtd = document.createElement('input');
    inpQtd.type = 'number';
    inpQtd.className = 'item-qtd';
    inpQtd.min = '0.000001';
    inpQtd.step = 'any';
    inpQtd.required = true;
    inpQtd.value = item ? String(item.quantidade) : '1';
    inpQtd.addEventListener('input', recalcularTotais);
    tdQtd.appendChild(inpQtd);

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
    inpUnit.type = 'number';
    inpUnit.className = 'item-unit';
    inpUnit.min = '0';
    inpUnit.step = '0.01';
    inpUnit.required = true;
    inpUnit.readOnly = true;
    inpUnit.title = 'Preço tabelado (custo médio + margem). Para reduzir o valor, utilize o campo Desconto.';
    inpUnit.value = item ? (item.valorUnitarioCentavos / 100).toFixed(2) : '0.00';
    tdUnit.appendChild(inpUnit);

    sel.addEventListener('change', async () => {
      const prodId = sel.value;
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
    inpDescPct.type = 'number';
    inpDescPct.className = 'item-desc-pct';
    inpDescPct.min = '0';
    inpDescPct.max = '100';
    inpDescPct.step = '0.01';
    const brutoInit = item ? Math.round((Number(item.quantidade) || 0) * Number(item.valorUnitarioCentavos || 0)) : 0;
    inpDescPct.value = item && brutoInit > 0 ? ((Number(item.descontoCentavos || 0) / brutoInit) * 100).toFixed(2) : '0.00';
    tdDescPct.appendChild(inpDescPct);

    const tdDesc = document.createElement('td');
    const inpDesc = document.createElement('input');
    inpDesc.type = 'number';
    inpDesc.className = 'item-desc';
    inpDesc.min = '0';
    inpDesc.step = '0.01';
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
    btnRem.type = 'button';
    btnRem.className = 'sec';
    btnRem.textContent = 'Remover';
    btnRem.addEventListener('click', () => {
      if (el('tbodyItensOrc').children.length > 1) {
        tr.remove();
        recalcularTotais();
      }
    });
    tdAc.appendChild(btnRem);

    tr.append(tdProd, tdQtd, tdCusto, tdMargem, tdUnit, tdDescPct, tdDesc, tdTot, tdAc);
    el('tbodyItensOrc').appendChild(tr);
    recalcularTotais();
  }

  function atualizarBotoesStatus(orc) {
    const st = orc?.status || '';
    el('btnSalvarOrc').hidden = Boolean(orc && st !== 'ABERTO');
    el('btnReabrirOrc').hidden = st !== 'APROVADO';
    el('btnCancelarOrc').hidden = !['ABERTO', 'APROVADO'].includes(st);
  }

  function ativarAba(aba) {
    const mapa = {
      form: { sec: el('painelFormularioOrc'), btn: el('tabBtnOrcForm') },
      aprovar: { sec: el('painelAprovarOrc'), btn: el('tabBtnOrcAprovar') },
      lista: { sec: el('painelListaOrc'), btn: el('tabBtnOrcLista') },
      historico: { sec: el('painelHistoricoOrc'), btn: el('tabBtnOrcHistorico') },
    };
    for (const [chave, obj] of Object.entries(mapa)) {
      const ativo = chave === aba;
      if (obj.sec) obj.sec.hidden = !ativo;
      if (obj.btn) obj.btn.classList.toggle('sec', !ativo);
    }
  }

  function statusAprovarMsg(msg, erro = false) {
    const n = el('statusAprovarOrc');
    if (!n) return;
    n.textContent = msg || '';
    n.classList.toggle('status-erro', Boolean(erro));
  }

  function formatarDetalhesHistorico(dadosJson) {
    if (!dadosJson) return '—';
    try {
      const obj = typeof dadosJson === 'string' ? JSON.parse(dadosJson) : dadosJson;
      if (!obj || typeof obj !== 'object') return '—';
      const partes = [];
      if (obj.codigoFormatado) partes.push(`Código: ${obj.codigoFormatado}`);
      if (obj.pedidoCodigoFormatado) partes.push(`Pedido: ${obj.pedidoCodigoFormatado}`);
      if (obj.justificativa) partes.push(`Justificativa: ${obj.justificativa}`);
      if (obj.valorTotalCentavos !== undefined && obj.valorTotalCentavos !== null) {
        partes.push(`Total: ${moeda(obj.valorTotalCentavos)}`);
      }
      if (obj.qtdItens !== undefined) partes.push(`Itens: ${obj.qtdItens}`);
      if (partes.length) return partes.join(' | ');
      return Object.entries(obj).map(([k, v]) => `${k}: ${v}`).join(' | ') || '—';
    } catch {
      return String(dadosJson);
    }
  }

  async function carregarHistoricoOrcamentos() {
    const tbody = el('tbodyHistoricoOrc');
    if (!tbody) return;
    const params = new URLSearchParams();
    const tipoBusca = el('tipoBuscaHistoricoOrc')?.value || '';
    const busca = el('buscaHistoricoOrc')?.value.trim() || '';
    if (tipoBusca) params.set('tipoBusca', tipoBusca);
    if (busca) params.set('busca', busca);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const { historico } = await api(`/api/vendas/orcamentos-historico${qs}`);
    tbody.replaceChildren();
    if (!historico || !historico.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 8;
      td.textContent = 'Nenhum registro encontrado no histórico de orçamentos.';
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
        formatarDetalhesHistorico(h.dados_json),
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
    orcamentoAtual = null;
    el('formOrcamento').reset();
    el('orcamentoId').value = '';
    el('tituloFormOrc').textContent = 'Novo Orçamento';
    el('tbodyItensOrc').replaceChildren();
    adicionarLinhaItem();
    atualizarBotoesStatus(null);
    statusMsg('');
  }

  function carregarOrcamentoNaTela(orc) {
    orcamentoAtual = orc;
    el('orcamentoId').value = orc.id;
    el('tituloFormOrc').textContent = `Orçamento ${orc.codigoFormatado} (${orc.status})`;
    el('orcClienteId').value = orc.clienteId;
    el('orcValidade').value = orc.validadeEm || '';
    el('orcDesconto').value = (orc.descontoCentavos / 100).toFixed(2);
    el('orcObservacoes').value = orc.observacoes || '';
    el('tbodyItensOrc').replaceChildren();
    for (const it of orc.itens || []) adicionarLinhaItem(it);
    atualizarBotoesStatus(orc);
  }

  async function carregarLista() {
    const params = new URLSearchParams();
    if (el('buscaOrc').value.trim()) params.set('q', el('buscaOrc').value.trim());
    if (el('filtroStatusOrc').value) params.set('status', el('filtroStatusOrc').value);
    const { orcamentos } = await api(`/api/vendas/orcamentos?${params.toString()}`);
    const tbody = el('tbodyListaOrc');
    tbody.replaceChildren();
    if (!orcamentos || !orcamentos.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 10;
      td.textContent = 'Nenhum orçamento registrado.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    (orcamentos || []).forEach((o, orcIdx) => {
      const classeGrupo = orcIdx % 2 === 0 ? 'orc-grupo-par' : 'orc-grupo-impar';
      const itens = Array.isArray(o.itensResumo) && o.itensResumo.length
        ? o.itensResumo
        : [{ nomeProduto: o.resumoProdutos || '—', quantidadeFormatada: '', descontoCentavos: 0, totalCentavos: null }];
      const span = itens.length;

      const tdCod = document.createElement('td'); tdCod.textContent = o.codigoFormatado; tdCod.rowSpan = span; tdCod.classList.add('orc-celula-fim');
      const tdCodCli = document.createElement('td'); tdCodCli.textContent = o.clienteCodigo || '—'; tdCodCli.rowSpan = span; tdCodCli.classList.add('orc-celula-fim');
      const tdCli = document.createElement('td'); tdCli.textContent = o.clienteNome || ''; tdCli.rowSpan = span; tdCli.classList.add('orc-celula-fim');
      const tdVal = document.createElement('td'); tdVal.textContent = fmtDataBr(o.validadeEm); tdVal.rowSpan = span; tdVal.classList.add('orc-celula-fim');
      const tdDescTot = document.createElement('td'); tdDescTot.textContent = moeda(o.descontoTotalCentavos || 0); tdDescTot.rowSpan = span; tdDescTot.classList.add('orc-celula-fim');
      const tdTot = document.createElement('td'); tdTot.textContent = moeda(o.valorTotalCentavos); tdTot.rowSpan = span; tdTot.classList.add('orc-celula-fim');
      const tdSt = document.createElement('td'); tdSt.rowSpan = span; tdSt.classList.add('orc-celula-fim');
      const sp = document.createElement('span');
      sp.className = `badge badge-${o.status}`;
      sp.textContent = o.status;
      tdSt.appendChild(sp);
      const tdPed = document.createElement('td'); tdPed.textContent = o.pedidoCodigoFormatado || '—'; tdPed.rowSpan = span; tdPed.classList.add('orc-celula-fim');
      const tdAc = document.createElement('td'); tdAc.rowSpan = span; tdAc.classList.add('orc-celula-fim');
      const wrapAc = document.createElement('div');
      wrapAc.className = 'acoes-tabela';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sec';
      btn.textContent = 'Abrir';
      btn.addEventListener('click', async () => {
        const res = await api(`/api/vendas/orcamentos/${o.id}`);
        carregarOrcamentoNaTela(res.orcamento);
        ativarAba('form');
      });
      wrapAc.appendChild(btn);
      if (o.status === 'APROVADO' && !o.pedidoVendaId) {
        const btnConcluir = document.createElement('button');
        btnConcluir.type = 'button';
        btnConcluir.className = 'ok';
        btnConcluir.textContent = 'Concluir Venda';
        btnConcluir.dataset.permissao = 'vendas.pedido.criar';
        btnConcluir.addEventListener('click', () => abrirModalConcluirOrc(o));
        wrapAc.appendChild(btnConcluir);
      } else if (o.status === 'CONVERTIDO' && o.pedidoVendaId) {
        const btnVerPed = document.createElement('button');
        btnVerPed.type = 'button';
        btnVerPed.className = 'sec';
        btnVerPed.textContent = 'Ver Pedido';
        btnVerPed.addEventListener('click', () => {
          window.location.href = `/vendas-pedidos.html?pedidoId=${encodeURIComponent(o.pedidoVendaId)}`;
        });
        wrapAc.appendChild(btnVerPed);
      }
      if (['ABERTO', 'APROVADO'].includes(o.status)) {
        const btnCanc = document.createElement('button');
        btnCanc.type = 'button';
        btnCanc.className = 'danger';
        btnCanc.textContent = 'Cancelar';
        btnCanc.dataset.permissao = 'vendas.orcamento.cancelar';
        btnCanc.addEventListener('click', () => abrirModalCancelarOrc(o));
        wrapAc.appendChild(btnCanc);
      }
      tdAc.appendChild(wrapAc);

      itens.forEach((it, idx) => {
        const tr = document.createElement('tr');
        tr.classList.add(classeGrupo);
        if (idx === itens.length - 1) tr.classList.add('orc-grupo-fim');
        const tdProd = document.createElement('td');
        if (it.quantidadeFormatada) {
          const descTxt = it.descontoCentavos > 0 ? ` | Desc: ${moeda(it.descontoCentavos)}` : '';
          const totTxt = it.totalCentavos !== null ? ` — ${moeda(it.totalCentavos)}` : '';
          tdProd.textContent = `${it.quantidadeFormatada}x ${it.nomeProduto}${totTxt}${descTxt}`;
        } else {
          tdProd.textContent = it.nomeProduto || '—';
        }
        if (idx === 0) {
          tr.append(tdCod, tdCodCli, tdCli, tdProd, tdVal, tdDescTot, tdTot, tdSt, tdPed, tdAc);
        } else {
          tr.append(tdProd);
        }
        tbody.appendChild(tr);
      });
    });
  }

  async function carregarPendentesAprovacao() {
    const tbody = el('tbodyAprovarOrc');
    if (!tbody) return;
    const params = new URLSearchParams({ status: 'ABERTO' });
    if (el('buscaAprovarOrc')?.value.trim()) params.set('q', el('buscaAprovarOrc').value.trim());
    const { orcamentos } = await api(`/api/vendas/orcamentos?${params.toString()}`);
    tbody.replaceChildren();
    if (!orcamentos || !orcamentos.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 10;
      td.textContent = 'Nenhum orçamento pendente de aprovação.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    orcamentos.forEach((o, orcIdx) => {
      const classeGrupo = orcIdx % 2 === 0 ? 'orc-grupo-par' : 'orc-grupo-impar';
      const itens = Array.isArray(o.itensResumo) && o.itensResumo.length
        ? o.itensResumo
        : [{ nomeProduto: o.resumoProdutos || '—', quantidadeFormatada: '', descontoCentavos: 0, totalCentavos: null }];
      const span = itens.length;

      const tdCod = document.createElement('td'); tdCod.textContent = o.codigoFormatado; tdCod.rowSpan = span; tdCod.classList.add('orc-celula-fim');
      const tdCodCli = document.createElement('td'); tdCodCli.textContent = o.clienteCodigo || '—'; tdCodCli.rowSpan = span; tdCodCli.classList.add('orc-celula-fim');
      const tdCli = document.createElement('td'); tdCli.textContent = o.clienteNome || ''; tdCli.rowSpan = span; tdCli.classList.add('orc-celula-fim');
      const tdVal = document.createElement('td'); tdVal.textContent = fmtDataBr(o.validadeEm); tdVal.rowSpan = span; tdVal.classList.add('orc-celula-fim');
      const tdDescPct = document.createElement('td'); tdDescPct.textContent = `${Number(o.descontoMedioPercentual || 0).toFixed(2)}%`; tdDescPct.rowSpan = span; tdDescPct.classList.add('orc-celula-fim');
      const tdDescTot = document.createElement('td'); tdDescTot.textContent = moeda(o.descontoTotalCentavos || 0); tdDescTot.rowSpan = span; tdDescTot.classList.add('orc-celula-fim');
      const tdTot = document.createElement('td'); tdTot.textContent = moeda(o.valorTotalCentavos); tdTot.rowSpan = span; tdTot.classList.add('orc-celula-fim');
      const tdSt = document.createElement('td'); tdSt.rowSpan = span; tdSt.classList.add('orc-celula-fim');
      const sp = document.createElement('span');
      sp.className = `badge badge-${o.status}`;
      sp.textContent = o.status;
      tdSt.appendChild(sp);
      const tdAc = document.createElement('td'); tdAc.rowSpan = span; tdAc.classList.add('orc-celula-fim');
      const wrapAcApr = document.createElement('div');
      wrapAcApr.className = 'acoes-tabela';
      const btnApr = document.createElement('button');
      btnApr.type = 'button';
      btnApr.className = 'ok';
      btnApr.textContent = 'Aprovar';
      btnApr.addEventListener('click', async () => {
        btnApr.disabled = true;
        try {
          const res = await api(`/api/vendas/orcamentos/${o.id}/aprovar`, { method: 'POST' });
          if (orcamentoAtual?.id === o.id) carregarOrcamentoNaTela(res.orcamento);
          await Promise.all([carregarPendentesAprovacao(), carregarLista()]);
          statusAprovarMsg(`Orçamento ${res.orcamento.codigoFormatado} aprovado com sucesso.`);
        } catch (err) {
          statusAprovarMsg(err.message, true);
        } finally {
          btnApr.disabled = false;
        }
      });
      const btnAbr = document.createElement('button');
      btnAbr.type = 'button';
      btnAbr.className = 'sec';
      btnAbr.textContent = 'Abrir';
      btnAbr.addEventListener('click', async () => {
        const res = await api(`/api/vendas/orcamentos/${o.id}`);
        carregarOrcamentoNaTela(res.orcamento);
        ativarAba('form');
      });
      wrapAcApr.append(btnApr, btnAbr);
      tdAc.appendChild(wrapAcApr);

      itens.forEach((it, idx) => {
        const tr = document.createElement('tr');
        tr.classList.add(classeGrupo);
        if (idx === itens.length - 1) tr.classList.add('orc-grupo-fim');
        const tdProd = document.createElement('td');
        if (it.quantidadeFormatada) {
          const descTxt = it.descontoCentavos > 0 ? ` | Desc: ${moeda(it.descontoCentavos)}` : '';
          const totTxt = it.totalCentavos !== null ? ` — ${moeda(it.totalCentavos)}` : '';
          tdProd.textContent = `${it.quantidadeFormatada}x ${it.nomeProduto}${totTxt}${descTxt}`;
        } else {
          tdProd.textContent = it.nomeProduto || '—';
        }
        if (idx === 0) {
          tr.append(tdCod, tdCodCli, tdCli, tdProd, tdVal, tdDescPct, tdDescTot, tdTot, tdSt, tdAc);
        } else {
          tr.append(tdProd);
        }
        tbody.appendChild(tr);
      });
    });
  }

  async function salvar(e) {
    e.preventDefault();
    try {
      const itens = [...el('tbodyItensOrc').querySelectorAll('tr')].map((tr) => {
        const produtoId = tr.querySelector('.item-prod').value;
        const info = precosTabelados.get(produtoId);
        if (produtoId && (!info || !info.possuiMargem)) {
          throw new Error('Todos os produtos do orçamento devem possuir margem de lucro cadastrada na Tabela de Margem de Lucro.');
        }
        return {
          produtoId,
          quantidade: tr.querySelector('.item-qtd').value,
          valorUnitarioCentavos: paraCentavos(tr.querySelector('.item-unit').value),
          descontoCentavos: paraCentavos(tr.querySelector('.item-desc').value),
        };
      });
      const corpo = {
        operacaoId: crypto.randomUUID(),
        clienteId: el('orcClienteId').value,
        validadeEm: el('orcValidade').value || null,
        descontoCentavos: paraCentavos(el('orcDesconto').value),
        observacoes: el('orcObservacoes').value,
        itens,
      };
      const id = el('orcamentoId').value;
      const res = id
        ? await api(`/api/vendas/orcamentos/${id}`, { method: 'PUT', body: JSON.stringify(corpo) })
        : await api('/api/vendas/orcamentos', { method: 'POST', body: JSON.stringify(corpo) });
      carregarOrcamentoNaTela(res.orcamento);
      await carregarLista();
      statusMsg(`Orçamento ${res.orcamento.codigoFormatado} salvo com sucesso.`);
    } catch (err) {
      statusMsg(err.message, true);
    }
  }

  el('formOrcamento').addEventListener('submit', salvar);
  el('orcDesconto').addEventListener('input', () => recalcularTotais(true));
  el('orcDescontoPct')?.addEventListener('input', () => {
    const subtotal = calcularSubtotalItens();
    const pct = Math.min(100, Math.max(0, Number(String(el('orcDescontoPct').value || '0').replace(',', '.')) || 0));
    el('orcDesconto').value = ((subtotal / 100) * (pct / 100)).toFixed(2);
    recalcularTotais(false);
  });
  el('btnAddItemOrc').addEventListener('click', () => adicionarLinhaItem());
  el('btnNovoOrcamento').addEventListener('click', () => {
    limparFormulario();
    ativarAba('form');
  });
  el('btnLimparOrc')?.addEventListener('click', limparFormulario);
  el('tabBtnOrcForm')?.addEventListener('click', () => ativarAba('form'));
  el('tabBtnOrcAprovar')?.addEventListener('click', () => {
    ativarAba('aprovar');
    carregarPendentesAprovacao().catch((e) => statusAprovarMsg(e.message, true));
  });
  el('tabBtnOrcLista')?.addEventListener('click', () => {
    ativarAba('lista');
    carregarLista().catch((e) => statusMsg(e.message, true));
  });
  el('tabBtnOrcHistorico')?.addEventListener('click', () => {
    ativarAba('historico');
    carregarHistoricoOrcamentos().catch((e) => {
      const st = el('statusHistoricoOrc');
      if (st) { st.textContent = e.message; st.classList.add('status-erro'); }
    });
  });
  el('btnFiltrarHistoricoOrc')?.addEventListener('click', () => {
    carregarHistoricoOrcamentos().catch((e) => {
      const st = el('statusHistoricoOrc');
      if (st) { st.textContent = e.message; st.classList.add('status-erro'); }
    });
  });
  el('btnLimparHistoricoOrc')?.addEventListener('click', () => {
    if (el('tipoBuscaHistoricoOrc')) el('tipoBuscaHistoricoOrc').value = '';
    if (el('buscaHistoricoOrc')) el('buscaHistoricoOrc').value = '';
    carregarHistoricoOrcamentos().catch((e) => {
      const st = el('statusHistoricoOrc');
      if (st) { st.textContent = e.message; st.classList.add('status-erro'); }
    });
  });
  el('btnAtualizarAprovarOrc')?.addEventListener('click', () => {
    carregarPendentesAprovacao().catch((e) => statusAprovarMsg(e.message, true));
  });
  el('btnImprimirOrcamento').addEventListener('click', () => window.print());
  el('btnAtualizarOrc').addEventListener('click', () => carregarLista().catch((e) => statusMsg(e.message, true)));
  el('filtroStatusOrc').addEventListener('change', () => carregarLista().catch((e) => statusMsg(e.message, true)));

  el('btnReabrirOrc').addEventListener('click', async () => {
    try {
      const res = await api(`/api/vendas/orcamentos/${el('orcamentoId').value}/reabrir`, { method: 'POST' });
      carregarOrcamentoNaTela(res.orcamento);
      await carregarLista();
      statusMsg(`Orçamento ${res.orcamento.codigoFormatado} reaberto para edição.`);
    } catch (err) { statusMsg(err.message, true); }
  });

  let orcCancelamentoPendente = null;
  let orcConclusaoPendente = null;

  function abrirModalConcluirOrc(orc) {
    orcConclusaoPendente = orc;
    el('orcResumoConcluir').textContent = `Tem certeza que deseja concluir a venda do orçamento ${orc.codigoFormatado} (${orc.clienteNome || 'Cliente'} — ${moeda(orc.valorTotalCentavos)})?`;
    el('dlgConcluirVendaOrc').showModal();
  }

  el('btnFecharDlgConcluirOrc')?.addEventListener('click', () => {
    orcConclusaoPendente = null;
    el('dlgConcluirVendaOrc')?.close();
  });

  el('btnConfirmarConcluirOrc')?.addEventListener('click', () => {
    if (!orcConclusaoPendente) return;
    const id = orcConclusaoPendente.id;
    orcConclusaoPendente = null;
    el('dlgConcluirVendaOrc')?.close();
    window.location.href = `/vendas-pedidos.html?orcamentoId=${encodeURIComponent(id)}`;
  });

  function statusListaOrcMsg(msg, erro = false) {
    const n = el('statusListaOrc');
    if (!n) return;
    n.textContent = msg || '';
    n.classList.toggle('status-erro', Boolean(erro));
  }

  function abrirModalCancelarOrc(orc) {
    orcCancelamentoPendente = orc;
    el('orcResumoCancelar').textContent = `Cancelar orçamento ${orc.codigoFormatado} (${orc.clienteNome || 'Cliente'})?`;
    el('orcJustificativaCancelar').value = '';
    const st = el('statusDlgCancelarOrc');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    el('dlgCancelarOrc').showModal();
    el('orcJustificativaCancelar').focus();
  }

  el('btnFecharDlgCancelarOrc')?.addEventListener('click', () => {
    orcCancelamentoPendente = null;
    el('dlgCancelarOrc')?.close();
  });

  el('formCancelarOrcDlg')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!orcCancelamentoPendente) return;
    const justificativa = String(el('orcJustificativaCancelar').value || '').trim();
    if (justificativa.length < 5) {
      const st = el('statusDlgCancelarOrc');
      if (st) { st.textContent = 'Informe uma justificativa com pelo menos 5 caracteres.'; st.classList.add('status-erro'); }
      return;
    }
    const btn = el('btnConfirmarCancelarOrc');
    btn.disabled = true;
    try {
      const orc = orcCancelamentoPendente;
      const res = await api(`/api/vendas/orcamentos/${encodeURIComponent(orc.id)}/cancelar`, {
        method: 'POST',
        body: JSON.stringify({ justificativa }),
      });
      orcCancelamentoPendente = null;
      el('dlgCancelarOrc').close();
      if (orcamentoAtual?.id === orc.id) carregarOrcamentoNaTela(res.orcamento);
      await Promise.all([carregarLista(), carregarPendentesAprovacao().catch(() => {})]);
      statusListaOrcMsg(`Orçamento ${res.orcamento.codigoFormatado} cancelado.`);
      statusMsg(`Orçamento ${res.orcamento.codigoFormatado} cancelado.`);
    } catch (err) {
      const st = el('statusDlgCancelarOrc');
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    } finally {
      btn.disabled = false;
    }
  });

  el('btnCancelarOrc').addEventListener('click', () => {
    if (!orcamentoAtual?.id) return;
    abrirModalCancelarOrc(orcamentoAtual);
  });

  Promise.all([
    api('/api/clientes?status=ATIVO'),
    api('/api/cadastros/produtos?status=ATIVO'),
    api('/api/cadastros/condicoes-pagamento?status=ATIVA'),
    api('/api/cadastros/margens-lucro').catch(() => ({ itens: [] })),
  ]).then(([c, p, cp, ml]) => {
    clientes = c.clientes || [];
    produtos = p.produtos || [];
    condicoes = cp.condicoes || [];
    precosTabelados = new Map((ml.itens || []).map((it) => [it.produtoId, it]));
    preencherSelect(el('orcClienteId'), clientes, (x) => `${x.codigoFormatado} - ${x.nomeSistema}`, 'Selecione o cliente...');
    limparFormulario();
    ativarAba('form');
    return Promise.all([
      carregarLista(),
      carregarPendentesAprovacao().catch(() => { }),
      carregarHistoricoOrcamentos().catch(() => { }),
    ]);
  }).catch((err) => statusMsg(err.message, true));
})();
