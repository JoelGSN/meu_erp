(() => {
  const KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);
  const token = () => sessionStorage.getItem(KEY) || '';
  if (!token()) { window.location.replace('/login.html'); return; }

  const state = {
    referencias: { centros: [], categorias: [], categoriasProdutos: [], gruposCaixa: [], fornecedores: [], condicoesPagamento: [], tiposDocumento: [] },
    recebimentosPendentes: [],
    op: crypto.randomUUID(),
    totalRecebimentosSelecionadosCentavos: 0,
  };

  function hoje() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function primeiroDiaMes(iso) {
    if (!iso || iso.length < 7) return hoje().slice(0, 7) + '-01';
    return `${iso.slice(0, 7)}-01`;
  }

  function money(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function setStatus(msg, erro = false) {
    const el = $('statusLancamentoNF');
    el.textContent = msg || '';
    el.className = erro ? 'status erro' : 'status ok';
  }

  async function api(url, opts = {}) {
    const headers = { 'Content-Type': 'application/json', 'x-session-token': token(), ...(opts.headers || {}) };
    const r = await fetch(url, { ...opts, headers });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) { window.location.replace('/login.html'); throw new Error('Sessão expirada.'); }
    if (!r.ok || d.ok === false) throw new Error(d.error || d.erro || d.mensagem || `Erro HTTP ${r.status}`);
    return d;
  }

  function fillSelect(sel, itens, vazio, fnLabel) {
    if (!sel) return;
    const opts = [];
    if (vazio !== null && vazio !== undefined) {
      const o = document.createElement('option');
      o.value = '';
      o.textContent = vazio;
      opts.push(o);
    }
    (itens || []).forEach((it) => {
      const o = document.createElement('option');
      o.value = it.id;
      o.textContent = fnLabel ? fnLabel(it) : it.nome;
      opts.push(o);
    });
    sel.replaceChildren(...opts);
  }

  function popularReferencias() {
    const ref = state.referencias;
    fillSelect($('fornecedorNF'), ref.fornecedores, 'Selecione...', (f) => `${f.codigo ? `${f.codigo} — ` : ''}${f.nome}`);
    fillSelect($('condicaoPagamentoNF'), ref.condicoesPagamento, 'Manual', (c) => c.nome);

    const tipos = (ref.tiposDocumento || []).filter((t) => !t.status || t.status === 'ATIVO');
    const selDoc = $('documentoOrigem');
    selDoc.replaceChildren(...tipos.map((t) => {
      const sig = t.sigla || t.codigo || t.nome;
      const o = document.createElement('option');
      o.value = sig;
      o.textContent = sig !== t.nome ? `${sig} — ${t.nome}` : t.nome;
      return o;
    }));
    const nfPadrao = tipos.find((t) => ['NF-E', 'NF', 'NFE'].includes(String(t.sigla || t.codigo || '').toUpperCase()));
    if (nfPadrao) selDoc.value = nfPadrao.sigla || nfPadrao.codigo || nfPadrao.nome;
  }

  function novaLinhaParcela(numero, vencimento = '', valor = '') {
    const tr = document.createElement('tr');
    const tdNum = document.createElement('td');
    tdNum.dataset.field = 'numero';
    tdNum.textContent = numero;

    const tdVenc = document.createElement('td');
    const inVenc = document.createElement('input');
    inVenc.type = 'date';
    inVenc.dataset.vencimento = '1';
    inVenc.value = vencimento || hoje();
    tdVenc.appendChild(inVenc);

    const tdVal = document.createElement('td');
    const inVal = document.createElement('input');
    inVal.type = 'number';
    inVal.step = '0.01';
    inVal.min = '0.01';
    inVal.dataset.valorParcela = '1';
    inVal.value = valor;
    inVal.addEventListener('input', somarParcelas);
    tdVal.appendChild(inVal);

    const tdAcao = document.createElement('td');
    const btnRem = document.createElement('button');
    btnRem.type = 'button';
    btnRem.className = 'sec';
    btnRem.textContent = 'Remover';
    btnRem.disabled = numero === 1;
    btnRem.addEventListener('click', () => {
      tr.remove();
      renumerarParcelas();
    });
    tdAcao.appendChild(btnRem);

    tr.append(tdNum, tdVenc, tdVal, tdAcao);
    return tr;
  }

  function parcelasForm(lista = [{ vencimento: hoje(), valor: '' }]) {
    $('tbodyParcelasForm').replaceChildren(...lista.map((p, i) => novaLinhaParcela(i + 1, p.vencimento, p.valor)));
    somarParcelas();
  }

  function renumerarParcelas() {
    [...$('tbodyParcelasForm').rows].forEach((r, i) => {
      r.querySelector('[data-field="numero"]').textContent = i + 1;
      r.querySelector('button').disabled = i === 0;
    });
    somarParcelas();
  }

  function somarParcelas() {
    const n = [...$('tbodyParcelasForm').querySelectorAll('[data-valor-parcela]')].reduce((s, i) => s + Number(i.value || 0), 0);
    $('somaParcelas').textContent = 'Soma das parcelas: ' + money(n);
  }

  function aplicarCondicaoPagamento() {
    const idCond = $('condicaoPagamentoNF').value;
    const cond = (state.referencias.condicoesPagamento || []).find((c) => c.id === idCond);
    if (!cond) return;
    const totalCentavos = Math.round(Number($('valorReconhecido').value || 0) * 100);
    if (totalCentavos <= 0) return setStatus('Informe o valor reconhecido antes de gerar as parcelas.', true);
    const dataBase = $('dataEmissao').value || hoje();
    const dias = Array.isArray(cond.vencimentosDias) && cond.vencimentosDias.length ? cond.vencimentosDias : [0];
    const base = Math.floor(totalCentavos / dias.length);
    let resto = totalCentavos - base * dias.length;
    const lista = dias.map((d) => {
      const cent = base + (resto > 0 ? 1 : 0);
      if (resto > 0) resto -= 1;
      const dt = new Date(`${dataBase}T12:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() + Number(d || 0));
      return { vencimento: dt.toISOString().slice(0, 10), valor: (cent / 100).toFixed(2) };
    });
    parcelasForm(lista);
    setStatus(`Geradas ${lista.length} parcela(s) conforme a condição "${cond.nome}".`);
  }

  function atualizarValorReconhecido() {
    const orig = Number($('valorOriginal').value || 0);
    const desc = Number($('descontoNF').value || 0);
    const acre = Number($('acrescimosNF').value || 0);
    const rec = Math.max(0, orig - desc + acre);
    $('valorReconhecido').value = rec > 0 ? rec.toFixed(2) : '';
    verificarDivergencia();
  }

  function verificarDivergencia() {
    const esperado = state.totalRecebimentosSelecionadosCentavos;
    const atual = Math.round(Number($('valorReconhecido').value || 0) * 100);
    const box = $('alertaDivergenciaNF');
    if (esperado > 0 && atual > 0 && esperado !== atual) {
      box.hidden = false;
      $('textoDivergenciaNF').textContent = `Atenção: o valor reconhecido (${money(atual / 100)}) difere do total dos recebimentos selecionados (${money(esperado / 100)}).`;
    } else {
      box.hidden = true;
    }
  }

  function renderRecebimentosPendentes() {
    const wrap = $('listaRecebimentosNF');
    const lista = state.recebimentosPendentes || [];
    $('qtdRecebimentosPendentes').textContent = String(lista.length);
    if (!lista.length) {
      wrap.innerHTML = '<p class="sub">Nenhum recebimento físico pendente de Nota Fiscal no momento.</p>';
      return;
    }
    const cards = lista.map((rec) => {
      const label = document.createElement('label');
      label.className = 'recebimento-nf-card';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = rec.id;
      cb.dataset.ordemId = rec.ordem_compra_id || '';
      cb.addEventListener('change', atualizarSelecaoRecebimentos);

      const info = document.createElement('div');
      const titulo = document.createElement('strong');
      const dataRec = rec.recebido_em ? String(rec.recebido_em).slice(0, 10).split('-').reverse().join('/') : '-';
      const docInfo = rec.documento_numero
        ? ` · ${[rec.documento_tipo || 'NF', rec.documento_numero].filter(Boolean).join(' ')}`
        : ' · Sem nº NF';
      titulo.textContent = `${rec.ordem_numero || 'Compra'} · Recebimento ${dataRec}${docInfo}`;
      const detalhe = document.createElement('div');
      detalhe.className = 'sub';
      const resumoItens = (rec.itens || []).map((i) => `${i.produto}: ${i.quantidade}`).join(', ');
      detalhe.textContent = `${rec.fornecedor || 'Sem fornecedor'} · ${money(rec.valorEstimado || 0)}${resumoItens ? ` (${resumoItens})` : ''}`;
      info.append(titulo, detalhe);
      label.append(cb, info);
      return label;
    });
    wrap.replaceChildren(...cards);
  }

  function renderItensRecebimentosNF(selecionados) {
    const bloco = $('blocoItensNF');
    const tbody = $('tbodyItensNF');
    if (!tbody || !bloco) return;
    const itens = [];
    selecionados.forEach((rec) => {
      (rec.itens || []).forEach((it) => itens.push({ ...it, recebimentoId: rec.id }));
    });
    if (!itens.length) {
      bloco.hidden = true;
      tbody.replaceChildren();
      return;
    }
    bloco.hidden = false;
    const cats = state.referencias.categoriasProdutos || [];
    const centros = state.referencias.centros || [];
    const grupos = state.referencias.gruposCaixa || [];

    const rows = itens.map((it) => {
      const tr = document.createElement('tr');
      const subtotalCentavos = Math.round(Number(it.quantidade || 0) * Number(it.valorUnitarioCentavos || 0));
      tr.dataset.recebimentoId = it.recebimentoId || '';
      tr.dataset.recebimentoItemId = it.recebimentoItemId || '';
      tr.dataset.produtoId = it.produtoId || '';
      tr.dataset.descricaoItem = it.produto || '';
      tr.dataset.quantidadeMicros = String(it.quantidadeMicros || 0);
      tr.dataset.unidadeMedida = it.unidade || '';
      tr.dataset.valorUnitarioCentavos = String(it.valorUnitarioCentavos || 0);
      tr.dataset.subtotalCentavos = String(subtotalCentavos);

      const tdProd = document.createElement('td');
      tdProd.textContent = it.produto || 'Item';
      const tdQtd = document.createElement('td');
      tdQtd.textContent = `${Number(it.quantidade || 0).toLocaleString('pt-BR', { maximumFractionDigits: 4 })} ${it.unidade || ''}`.trim();
      const tdUnit = document.createElement('td');
      tdUnit.textContent = money((it.valorUnitarioCentavos || 0) / 100);
      const tdSub = document.createElement('td');
      tdSub.textContent = money(subtotalCentavos / 100);

      const tdCat = document.createElement('td');
      const selCat = document.createElement('select');
      selCat.className = 'nf-item-categoria';
      fillSelect(selCat, cats, 'Sem categoria', (c) => c.nome);
      if (it.categoriaProdutoId) selCat.value = it.categoriaProdutoId;
      tdCat.appendChild(selCat);

      const tdCentro = document.createElement('td');
      const selCentro = document.createElement('select');
      selCentro.className = 'nf-item-centro';
      fillSelect(selCentro, centros, 'Selecione...', (c) => c.nome);
      const catInit = cats.find((c) => c.id === selCat.value);
      const centroInit = catInit?.centro_custo_id || it.centroCustoId || '';
      if (centroInit) selCentro.value = centroInit;
      tdCentro.appendChild(selCentro);

      const tdTipo = document.createElement('td');
      const selTipo = document.createElement('select');
      selTipo.className = 'nf-item-tipo';
      [['DEBITO', 'Débito'], ['CREDITO', 'Crédito']].forEach(([v, lbl]) => {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = lbl;
        selTipo.appendChild(o);
      });
      tdTipo.appendChild(selTipo);

      const tdGrupo = document.createElement('td');
      const selGrupo = document.createElement('select');
      selGrupo.className = 'nf-item-grupo';
      const popularGrupos = (tipoSel) => {
        const filtrados = grupos.filter((g) => String(g.tipo || '').toUpperCase() === tipoSel);
        fillSelect(selGrupo, filtrados, 'Selecione...', (g) => g.nome);
      };
      popularGrupos(selTipo.value);
      tdGrupo.appendChild(selGrupo);

      selCat.addEventListener('change', () => {
        const cat = cats.find((c) => c.id === selCat.value);
        if (cat?.centro_custo_id) selCentro.value = cat.centro_custo_id;
      });
      selTipo.addEventListener('change', () => popularGrupos(selTipo.value));

      tr.append(tdProd, tdQtd, tdUnit, tdSub, tdCat, tdCentro, tdTipo, tdGrupo);
      return tr;
    });
    tbody.replaceChildren(...rows);
  }

  function atualizarSelecaoRecebimentos() {
    const cbs = [...$('listaRecebimentosNF').querySelectorAll('input[type="checkbox"]:checked')];
    const selecionados = state.recebimentosPendentes.filter((r) => cbs.some((cb) => cb.value === r.id));
    renderItensRecebimentosNF(selecionados);

    if (!selecionados.length) {
      state.totalRecebimentosSelecionadosCentavos = 0;
      verificarDivergencia();
      return;
    }

    const totalCent = selecionados.reduce((s, r) => s + Math.round(Number(r.valorEstimado || 0) * 100), 0);
    state.totalRecebimentosSelecionadosCentavos = totalCent;

    const primeiro = selecionados[0];
    if (primeiro.fornecedor_id) $('fornecedorNF').value = primeiro.fornecedor_id;
    $('descricaoNF').value = selecionados.length === 1
      ? `Nota Fiscal referente a ${primeiro.ordem_numero || 'recebimento de compra'}`
      : `Nota Fiscal referente a ${selecionados.length} recebimentos (${selecionados.map((r) => r.ordem_numero).filter(Boolean).join(', ')})`;

    if (primeiro.documento_tipo && $('documentoOrigem')) {
      const docTipo = String(primeiro.documento_tipo).trim();
      if ([...$('documentoOrigem').options].some((o) => o.value === docTipo)) {
        $('documentoOrigem').value = docTipo;
      }
    }
    if (primeiro.documento_numero && !$('documentoNumero').value.trim()) {
      $('documentoNumero').value = primeiro.documento_numero;
    }
    if (primeiro.data_emissao_nf) {
      $('dataEmissao').value = String(primeiro.data_emissao_nf).slice(0, 10);
      $('dataCompetencia').value = primeiroDiaMes($('dataEmissao').value);
    }

    $('valorOriginal').value = (totalCent / 100).toFixed(2);
    atualizarValorReconhecido();

    const conds = state.referencias?.condicoesPagamento || [];
    const condNomeNorm = String(primeiro.condicao_pagamento || '').trim().toLowerCase();
    const condMatch = conds.find((c) =>
      (primeiro.condicao_pagamento_id && c.id === primeiro.condicao_pagamento_id) ||
      (primeiro.condicao_pagamento && (c.id === primeiro.condicao_pagamento || String(c.nome || '').trim().toLowerCase() === condNomeNorm))
    );
    if (condMatch) {
      $('condicaoPagamentoNF').value = condMatch.id;
      aplicarCondicaoPagamento();
    } else if (primeiro.condicao_pagamento_vencimentos_json) {
      try {
        const dias = JSON.parse(primeiro.condicao_pagamento_vencimentos_json);
        if (Array.isArray(dias) && dias.length && totalCent > 0) {
          const dataBase = $('dataEmissao').value || hoje();
          const base = Math.floor(totalCent / dias.length);
          let resto = totalCent - base * dias.length;
          parcelasForm(dias.map((d) => {
            const cent = base + (resto > 0 ? 1 : 0);
            if (resto > 0) resto -= 1;
            const dt = new Date(`${dataBase}T12:00:00Z`);
            dt.setUTCDate(dt.getUTCDate() + Number(d || 0));
            return { vencimento: dt.toISOString().slice(0, 10), valor: (cent / 100).toFixed(2) };
          }));
        }
      } catch {}
    } else if ($('tbodyParcelasForm').rows.length === 1) {
      const valInput = $('tbodyParcelasForm').rows[0].querySelector('[data-valor-parcela]');
      if (valInput) {
        valInput.value = (totalCent / 100).toFixed(2);
        somarParcelas();
      }
    }
  }

  function limparFormulario() {
    state.op = crypto.randomUUID();
    state.totalRecebimentosSelecionadosCentavos = 0;
    $('listaRecebimentosNF').querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = false; });
    renderItensRecebimentosNF([]);
    $('documentoNumero').value = '';
    $('fornecedorNF').value = '';
    $('descricaoNF').value = '';
    const dt = hoje();
    $('dataEmissao').value = dt;
    $('dataCompetencia').value = primeiroDiaMes(dt);
    $('condicaoPagamentoNF').value = '';
    $('valorOriginal').value = '';
    $('descontoNF').value = '0';
    $('acrescimosNF').value = '0';
    $('valorReconhecido').value = '';
    $('justificativaDivergencia').value = '';
    $('observacoesNF').value = '';
    $('alertaDivergenciaNF').hidden = true;
    parcelasForm([{ vencimento: dt, valor: '' }]);
  }

  async function lancarNF() {
    const recebimentoIds = [...$('listaRecebimentosNF').querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value);
    if (!recebimentoIds.length) {
      return setStatus('Selecione ao menos um recebimento físico para lançar a Nota Fiscal.', true);
    }

    const parcelas = [...$('tbodyParcelasForm').rows].map((r) => ({
      vencimento: r.querySelector('[data-vencimento]').value,
      valor: r.querySelector('[data-valor-parcela]').value,
    }));
    const totalParcelas = parcelas.reduce((s, p) => s + Number(p.valor || 0), 0);
    const reconhecido = Number($('valorReconhecido').value || 0);
    if (!parcelas.length || Math.round(totalParcelas * 100) !== Math.round(reconhecido * 100)) {
      return setStatus('A soma das parcelas precisa corresponder ao valor reconhecido.', true);
    }

    const itens = [...($('tbodyItensNF')?.rows || [])].map((tr) => ({
      recebimentoId: tr.dataset.recebimentoId || null,
      recebimentoItemId: tr.dataset.recebimentoItemId || null,
      produtoId: tr.dataset.produtoId || null,
      descricaoItem: tr.dataset.descricaoItem || '',
      quantidadeMicros: Number(tr.dataset.quantidadeMicros || 0),
      unidadeMedida: tr.dataset.unidadeMedida || null,
      valorUnitarioCentavos: Number(tr.dataset.valorUnitarioCentavos || 0),
      subtotalCentavos: Number(tr.dataset.subtotalCentavos || 0),
      categoriaProdutoId: tr.querySelector('.nf-item-categoria')?.value || null,
      centroCustoId: tr.querySelector('.nf-item-centro')?.value || null,
      tipoFluxo: tr.querySelector('.nf-item-tipo')?.value || 'DEBITO',
      grupoCaixaId: tr.querySelector('.nf-item-grupo')?.value || null,
    }));

    const body = {
      origem: 'ORDEM_DE_COMPRA',
      recebimentoIds,
      itens,
      condicaoPagamentoId: $('condicaoPagamentoNF').value || null,
      fornecedorId: $('fornecedorNF').value || null,
      descricao: $('descricaoNF').value,
      centroCustoId: itens[0]?.centroCustoId || null,
      dataEmissao: $('dataEmissao').value || null,
      dataCompetencia: $('dataCompetencia').value || null,
      dataLancamento: hoje(),
      documentoOrigem: $('documentoOrigem').value,
      documentoNumero: $('documentoNumero').value,
      valorOriginal: $('valorOriginal').value,
      desconto: $('descontoNF').value || '0',
      acrescimos: $('acrescimosNF').value || '0',
      valorReconhecido: $('valorReconhecido').value,
      justificativaDivergencia: $('justificativaDivergencia').value,
      observacoes: $('observacoesNF').value,
      parcelas,
      vencimento: parcelas[0]?.vencimento,
      operacaoId: state.op,
    };

    const btn = $('btnLancarNF');
    btn.disabled = true;
    try {
      const resp = await api('/api/financeiro/contas-pagar', { method: 'POST', body: JSON.stringify(body) });
      setStatus(`Nota Fiscal lançada com sucesso! Título ${resp.conta?.numero || ''} já liberado no Contas a Pagar.`);
      limparFormulario();
      await Promise.all([carregarRecebimentosPendentes(), carregarNotasLancadas()]);
    } catch (e) {
      setStatus(e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function carregarRecebimentosPendentes() {
    const r = await api('/api/financeiro/contas-pagar/recebimentos-pendentes');
    state.recebimentosPendentes = r.recebimentos || [];
    renderRecebimentosPendentes();
  }

  async function carregarNotasLancadas() {
    const params = new URLSearchParams();
    const busca = $('filtroBuscaNF').value.trim();
    const conf = $('filtroConferenciaNF').value;
    if (busca) params.set('q', busca);
    if (conf) params.set('conferencia', conf);
    const r = await api(`/api/fiscal/notas-fiscais?${params.toString()}`);

    const mapa = new Map();
    (r.parcelas || []).forEach((p) => {
      const id = p.conta_id;
      if (!mapa.has(id)) {
        mapa.set(id, { ...p, totalOriginal: Number(p.valorOriginal || 0) });
      } else {
        mapa.get(id).totalOriginal += Number(p.valorOriginal || 0);
      }
    });

    const tbody = $('tbodyNotasLancadas');
    const lista = [...mapa.values()];
    if (!lista.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 8;
      td.className = 'sub';
      td.textContent = 'Nenhuma Nota Fiscal lançada encontrada.';
      tr.appendChild(td);
      tbody.replaceChildren(tr);
      return;
    }

    tbody.replaceChildren(...lista.map((nf) => {
      const tr = document.createElement('tr');
      const tdNum = document.createElement('td');
      tdNum.textContent = nf.conta_codigo ? `CP${String(nf.conta_codigo).padStart(6, '0')}` : '-';
      const tdDoc = document.createElement('td');
      tdDoc.textContent = [nf.documento_origem, nf.documento_numero].filter(Boolean).join(' ') || '-';
      const tdForn = document.createElement('td');
      tdForn.textContent = nf.fornecedor || nf.favorecido || '-';
      const tdEmis = document.createElement('td');
      tdEmis.textContent = nf.data_emissao ? String(nf.data_emissao).slice(0, 10) : '-';
      const tdVal = document.createElement('td');
      tdVal.textContent = money(nf.valor_reconhecido_centavos != null ? nf.valor_reconhecido_centavos / 100 : nf.totalOriginal);

      const tdConf = document.createElement('td');
      const badgeConf = document.createElement('span');
      const isConf = nf.situacao_conferencia === 'CONFERIDO';
      badgeConf.className = `badge ${isConf ? 'badge-conferido' : 'badge-pendente'}`;
      badgeConf.textContent = isConf ? 'Conferido' : 'Pendente de conferência';
      tdConf.appendChild(badgeConf);

      const tdSit = document.createElement('td');
      tdSit.textContent = nf.situacao || '-';
      const tdUser = document.createElement('td');
      tdUser.textContent = nf.criado_por_nome || '-';

      tr.append(tdNum, tdDoc, tdForn, tdEmis, tdVal, tdConf, tdSit, tdUser);
      return tr;
    }));
  }

  $('dataEmissao').addEventListener('change', () => {
    if ($('dataEmissao').value) $('dataCompetencia').value = primeiroDiaMes($('dataEmissao').value);
    if ($('condicaoPagamentoNF').value && Number($('valorReconhecido').value || 0) > 0) aplicarCondicaoPagamento();
  });
  $('valorOriginal').addEventListener('input', () => {
    atualizarValorReconhecido();
    if ($('condicaoPagamentoNF').value && Number($('valorReconhecido').value || 0) > 0) aplicarCondicaoPagamento();
  });
  $('descontoNF').addEventListener('input', () => {
    atualizarValorReconhecido();
    if ($('condicaoPagamentoNF').value && Number($('valorReconhecido').value || 0) > 0) aplicarCondicaoPagamento();
  });
  $('acrescimosNF').addEventListener('input', () => {
    atualizarValorReconhecido();
    if ($('condicaoPagamentoNF').value && Number($('valorReconhecido').value || 0) > 0) aplicarCondicaoPagamento();
  });
  $('valorReconhecido').addEventListener('input', () => {
    verificarDivergencia();
    if ($('condicaoPagamentoNF').value && Number($('valorReconhecido').value || 0) > 0) aplicarCondicaoPagamento();
  });
  $('condicaoPagamentoNF').addEventListener('change', aplicarCondicaoPagamento);
  $('btnAdicionarParcelaNF').addEventListener('click', () => {
    const prox = $('tbodyParcelasForm').rows.length + 1;
    $('tbodyParcelasForm').appendChild(novaLinhaParcela(prox, hoje(), ''));
    renumerarParcelas();
  });
  $('btnLancarNF').addEventListener('click', lancarNF);
  $('btnLimparNF').addEventListener('click', limparFormulario);
  $('btnAtualizarNFs').addEventListener('click', carregarNotasLancadas);
  $('filtroConferenciaNF').addEventListener('change', carregarNotasLancadas);
  $('filtroBuscaNF').addEventListener('keydown', (e) => { if (e.key === 'Enter') carregarNotasLancadas(); });

  (async () => {
    try {
      const ref = await api('/api/financeiro/contas-pagar/referencias');
      state.referencias = ref;
      popularReferencias();
      limparFormulario();
      await Promise.all([carregarRecebimentosPendentes(), carregarNotasLancadas()]);
    } catch (e) {
      setStatus(e.message, true);
    }
  })();
})();
