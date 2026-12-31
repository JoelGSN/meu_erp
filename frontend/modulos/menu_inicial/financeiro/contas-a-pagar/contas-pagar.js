(function () {
  const KEY = 'api_banco_sessao_token';
  const state = { usuario: null, referencias: {}, recebimentos: [], parcelasAtuais: [], conta: null, editando: false, op: crypto.randomUUID() };
  const $ = (id) => document.getElementById(id);
  const token = () => sessionStorage.getItem(KEY) || '';
  const clone = (id) => $(id).content.cloneNode(true);
  const text = (root, field, value) => { root.querySelector(`[data-field="${field}"]`).textContent = value ?? ''; };

  function showEmpty(tbody, columns, message) {
    const row = clone('templateLinhaVaziaFinanceira');
    const cell = row.querySelector('td');
    cell.colSpan = columns;
    cell.textContent = message;
    tbody.replaceChildren(row);
  }

  function setOptions(select, firstLabel, items, label) {
    const options = [clone('templateOpcaoFinanceira')];
    const first = options[0].querySelector('option');
    first.value = '';
    first.textContent = firstLabel;
    items.forEach((item) => {
      const option = clone('templateOpcaoFinanceira').querySelector('option');
      option.value = item.id;
      option.textContent = label(item);
      options.push(option);
    });
    select.replaceChildren(...options);
  }

  const tem = (p) => ['PROPRIETARIO', 'ADMIN'].includes(state.usuario?.perfil) || state.usuario?.flags?.[p] === true || Number(state.usuario?.flags?.[p]) === 1;

  async function api(url, opt = {}) {
    const r = await fetch(url, { ...opt, headers: { 'Content-Type': 'application/json', 'x-session-token': token(), ...(opt.headers || {}) } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Error(d.error || 'Falha na operação.');
    return d;
  }

  const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const dataBR = (v) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '—';
  };
  function setStatus(id, msg, bad = false) {
    const x = $(id);
    if (x) { x.textContent = msg || ''; x.classList.toggle('erro', Boolean(bad)); }
  }
  function hoje() { return new Date().toISOString().slice(0, 10); }
  function primeiroDiaDoMes(iso) {
    const base = /^\d{4}-\d{2}-\d{2}$/.test(String(iso || '')) ? String(iso) : hoje();
    return `${base.slice(0, 8)}01`;
  }
  function atualizarCompetenciaAutomatica() {
    const comp = $('dataCompetencia');
    if (!comp || comp.dataset.editadaManual === '1') return;
    comp.value = primeiroDiaDoMes($('dataEmissao')?.value || hoje());
  }

  async function carregarReferencias() {
    const r = await api('/api/financeiro/contas-pagar/referencias');
    state.referencias = r;
    setOptions($('fornecedorConta'), 'Sem fornecedor cadastrado', r.fornecedores || [], (f) => f.nome);
    setOptions($('filtroFornecedor'), 'Todos', r.fornecedores || [], (f) => f.nome);
    if ($('centroConta')) setOptions($('centroConta'), 'Sem centro de custo', r.centros || [], (c) => `${c.codigo} — ${c.nome}`);
    setOptions($('filtroCentro'), 'Todos', r.centros || [], (c) => c.nome);
    if ($('categoriaConta')) setOptions($('categoriaConta'), 'Sem categoria', r.categorias || [], (c) => c.nome);
    setOptions($('filtroCategoria'), 'Todas', r.categorias || [], (c) => c.nome);
    setOptions($('condicaoPagamentoConta'), 'Definir parcelas manualmente', r.condicoesPagamento || [], (c) => `${c.codigo} — ${c.nome}`);
    const selDoc = $('documentoOrigem');
    if (selDoc) {
      selDoc.replaceChildren(new Option('Selecione...', ''));
      for (const td of (r.tiposDocumento || [])) {
        selDoc.appendChild(new Option(`${td.sigla} — ${td.nome}`, td.sigla));
      }
    }

    if (tem('financeiro.contas_pagar.criar')) {
      const recResp = await api('/api/financeiro/contas-pagar/recebimentos-pendentes');
      state.recebimentos = recResp.recebimentos || [];
      renderListaRecebimentosNF();
    }
    if (tem('financeiro.contas_pagar.pagar')) {
      try {
        const b = await api('/api/cadastros/bancos');
        const bancos = b.bancos || [];
        setOptions($('contaBancariaPagamento'), 'Não vinculada', bancos, (x) => `${x.nomeBanco} — ${x.agencia || ''} / ${x.conta || ''}`);
        setOptions($('contaBancariaLote'), 'Não vinculada', bancos, (x) => `${x.nomeBanco} — ${x.agencia || ''} / ${x.conta || ''}`);
      } catch {}
    }
  }

  function renderListaRecebimentosNF() {
    const cont = $('listaRecebimentosNF');
    if (!cont) return;
    if (!state.recebimentos.length) {
      cont.innerHTML = '<span class="permissao-aviso">Nenhum recebimento físico pendente de Nota Fiscal.</span>';
      return;
    }
    cont.replaceChildren(...state.recebimentos.map((rec) => {
      const lbl = document.createElement('label');
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.value = rec.id;
      chk.dataset.fornecedor = rec.fornecedor_id;
      chk.addEventListener('change', atualizarSelecaoRecebimentos);
      const span = document.createElement('span');
      span.textContent = `${rec.ordem_numero} · ${rec.fornecedor} · ${dataBR(rec.recebido_em)} · Previsto: ${money(rec.valorEstimado)} (${rec.itens.map((i) => `${i.produto}: ${i.quantidade}`).join(', ')})`;
      lbl.append(chk, span);
      return lbl;
    }));
  }

  function popularGruposFluxoSelect(selGrupo, tipoFluxo, valorAtual = '') {
    const grupos = (state.referencias?.gruposCaixa || []).filter((g) => g.tipo === tipoFluxo);
    selGrupo.replaceChildren(new Option('Selecione o grupo...', ''));
    for (const g of grupos) {
      selGrupo.appendChild(new Option(g.nome, g.id));
    }
    if (valorAtual && grupos.some((g) => g.id === valorAtual)) selGrupo.value = valorAtual;
  }

  function renderItensRecebimentosNF(marcados) {
    const bloco = $('blocoItensNF');
    const tbody = $('tbodyItensNF');
    if (!bloco || !tbody) return;
    const itens = marcados.flatMap((rec) => (rec.itens || []).map((it) => ({ ...it, recebimentoId: rec.id, ordemNumero: rec.ordem_numero })));
    bloco.hidden = !itens.length;
    if (!itens.length) {
      tbody.innerHTML = '';
      return;
    }
    const categoriasProd = state.referencias?.categoriasProdutos || [];
    const centros = state.referencias?.centros || [];
    tbody.replaceChildren(...itens.map((it) => {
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
      tdProd.textContent = `${it.codigoProduto ? `${it.codigoProduto} · ` : ''}${it.produto} (${it.ordemNumero})`;

      const tdQtd = document.createElement('td');
      tdQtd.textContent = `${it.quantidade} ${it.unidade || ''} · ${money(subtotalCentavos / 100)}`;

      const tdCat = document.createElement('td');
      const selCat = document.createElement('select');
      selCat.className = 'nf-item-categoria';
      selCat.appendChild(new Option('Sem categoria', ''));
      for (const c of categoriasProd) selCat.appendChild(new Option(c.nome, c.id));
      selCat.value = it.categoriaProdutoId || '';
      tdCat.appendChild(selCat);

      const tdCentro = document.createElement('td');
      const selCentro = document.createElement('select');
      selCentro.className = 'nf-item-centro';
      selCentro.appendChild(new Option('Selecione...', ''));
      for (const cc of centros) selCentro.appendChild(new Option(`${cc.codigo} — ${cc.nome}`, cc.id));
      const catInicial = categoriasProd.find((c) => c.id === selCat.value);
      selCentro.value = catInicial?.centroCustoId || it.centroCustoId || '';
      tdCentro.appendChild(selCentro);

      const tdTipo = document.createElement('td');
      const selTipo = document.createElement('select');
      selTipo.className = 'nf-item-tipo';
      selTipo.appendChild(new Option('Débito', 'DEBITO'));
      selTipo.appendChild(new Option('Crédito', 'CREDITO'));
      selTipo.value = 'DEBITO';
      tdTipo.appendChild(selTipo);

      const tdGrupo = document.createElement('td');
      const selGrupo = document.createElement('select');
      selGrupo.className = 'nf-item-grupo';
      popularGruposFluxoSelect(selGrupo, 'DEBITO');
      tdGrupo.appendChild(selGrupo);

      selCat.addEventListener('change', () => {
        const cat = categoriasProd.find((c) => c.id === selCat.value);
        if (cat?.centroCustoId) selCentro.value = cat.centroCustoId;
      });
      selTipo.addEventListener('change', () => {
        popularGruposFluxoSelect(selGrupo, selTipo.value);
      });

      tr.append(tdProd, tdQtd, tdCat, tdCentro, tdTipo, tdGrupo);
      return tr;
    }));
  }

  function atualizarSelecaoRecebimentos() {
    const marcados = [...$('listaRecebimentosNF').querySelectorAll('input[type="checkbox"]:checked')].map((cb) => state.recebimentos.find((r) => r.id === cb.value)).filter(Boolean);
    renderItensRecebimentosNF(marcados);
    if (!marcados.length) return;
    const primeiro = marcados[0];
    $('fornecedorConta').value = primeiro.fornecedor_id;
    if ($('centroConta')) $('centroConta').value = primeiro.centro_custo_id;
    const totalPrevisto = marcados.reduce((s, r) => s + Number(r.valorEstimado || 0), 0);
    $('valorOriginal').value = totalPrevisto.toFixed(2);
    $('valorReconhecido').value = Math.max(0, totalPrevisto - Number($('descontoConta').value || 0) + Number($('acrescimosConta').value || 0)).toFixed(2);
    if (!$('descricaoConta').value.trim()) {
      $('descricaoConta').value = `NF referente a ${[...new Set(marcados.map((m) => m.ordem_numero))].join(', ')}`;
    }
    if (primeiro.documento_tipo && $('documentoOrigem') && !$('documentoOrigem').value) {
      const docTipo = String(primeiro.documento_tipo).trim();
      if ([...$('documentoOrigem').options].some((o) => o.value === docTipo)) {
        $('documentoOrigem').value = docTipo;
      }
    }
    if (primeiro.documento_numero && !$('documentoNumero').value) $('documentoNumero').value = primeiro.documento_numero;
    if (primeiro.data_emissao_nf && !$('dataEmissao').value) $('dataEmissao').value = primeiro.data_emissao_nf;
    atualizarCompetenciaAutomatica();
    if ($('condicaoPagamentoConta')) {
      const conds = state.referencias?.condicoesPagamento || [];
      const condNomeNorm = String(primeiro.condicao_pagamento || '').trim().toLowerCase();
      const condMatch = conds.find((c) =>
        (primeiro.condicao_pagamento_id && c.id === primeiro.condicao_pagamento_id) ||
        (primeiro.condicao_pagamento && (c.id === primeiro.condicao_pagamento || String(c.nome || '').trim().toLowerCase() === condNomeNorm))
      );
      if (condMatch) {
        $('condicaoPagamentoConta').value = condMatch.id;
        aplicarCondicaoPagamento();
      } else if (primeiro.condicao_pagamento_vencimentos_json) {
        try {
          const dias = JSON.parse(primeiro.condicao_pagamento_vencimentos_json);
          if (Array.isArray(dias) && dias.length) {
            const totalCentavos = Math.round(Number($('valorReconhecido').value || 0) * 100);
            if (totalCentavos > 0) {
              const dataBase = $('dataEmissao').value || hoje();
              const baseMs = Date.parse(`${dataBase}T00:00:00Z`);
              const baseVal = Math.floor(totalCentavos / dias.length);
              const resto = totalCentavos - baseVal * dias.length;
              const linhas = dias.map((d, idx) => ({
                vencimento: new Date(baseMs + Number(d || 0) * 86400000).toISOString().slice(0, 10),
                valor: ((baseVal + (idx === dias.length - 1 ? resto : 0)) / 100).toFixed(2),
              }));
              parcelasForm(linhas);
            }
          }
        } catch {}
      }
    }
    $('justificativaDivergencia').placeholder = `Valor previsto dos recebimentos: ${money(totalPrevisto)}`;
  }

  function filtros() {
    const p = new URLSearchParams();
    const m = [
      ['q', 'filtroBusca'], ['status', 'filtroStatus'], ['conferencia', 'filtroConferencia'],
      ['origem', 'filtroOrigem'], ['fornecedorId', 'filtroFornecedor'], ['centroCustoId', 'filtroCentro'],
      ['categoriaId', 'filtroCategoria'], ['dataInicial', 'filtroDataInicial'], ['dataFinal', 'filtroDataFinal'],
      ['ordenarPor', 'filtroOrdenacao'],
    ];
    for (const [k, id] of m) {
      const v = $(id)?.value?.trim();
      if (v) p.set(k, v);
    }
    return p;
  }

  async function carregarContas() {
    if (!tem('financeiro.contas_pagar.visualizar')) return;
    try {
      const r = await api('/api/financeiro/contas-pagar?' + filtros());
      renderLista(r);
    } catch (e) {
      showEmpty($('tbodyContasPagar'), 13, e.message);
    }
  }

  function renderLista(r) {
    const x = r.resumo || {};
    state.parcelasAtuais = r.parcelas || [];
    $('totalEmAberto').textContent = money(x.totalEmAberto);
    $('totalVencido').textContent = money(x.totalVencido);
    $('totalAVencer7d').textContent = money(x.totalAVencer7d);
    $('totalAVencer15d').textContent = money(x.totalAVencer15d);
    $('totalAVencer30d').textContent = money(x.totalAVencer30d);
    $('totalPagoMes').textContent = money(x.totalPagoMes);
    $('qtdEmAberto').textContent = `${x.quantidadeEmAberto || 0} (${x.quantidadePendenteConferencia || 0} pend. conf.)`;
    $('qtdVencidos').textContent = x.quantidadeParcelasVencidas ?? x.quantidadeVencida ?? 0;

    const tb = $('tbodyContasPagar');
    if (!state.parcelasAtuais.length) {
      showEmpty(tb, 13, 'Nenhum título encontrado.');
      return;
    }

    const podePagar = tem('financeiro.contas_pagar.pagar');
    const rows = state.parcelasAtuais.map((p) => {
      const row = clone('templateLinhaContaPagar');
      const tr = row.querySelector('tr');
      const chk = tr.querySelector('.chk-item-lote');
      const pagavel = podePagar && p.saldo_centavos > 0 && p.situacao !== 'CANCELADO' && p.situacao_conferencia === 'CONFERIDO';
      chk.disabled = !pagavel;
      chk.dataset.conta = p.conta_id;
      chk.dataset.parcela = p.id;
      if (!pagavel) {
        chk.title = !podePagar
          ? 'Sem permissão para pagar.'
          : p.situacao_conferencia !== 'CONFERIDO'
            ? 'Título pendente de conferência financeira/fiscal. Confira antes de pagar.'
            : 'Parcela sem saldo em aberto.';
      } else {
        chk.title = 'Selecionar para pagamento em lote';
      }

      const detalhe = tr.querySelector('.btn-detalhe-conta');
      detalhe.textContent = `CP${String(p.conta_codigo).padStart(6, '0')} · ${p.fornecedor || p.favorecido}`;
      detalhe.dataset.id = p.conta_id;
      text(row, 'descricao', p.descricao);
      text(row, 'documento', p.documento_numero || '—');
      text(row, 'centro', p.centro_custo || '—');
      text(row, 'origem', p.origem === 'ORDEM_DE_COMPRA' ? 'Suprimentos' : p.origem);

      const tagConf = tr.querySelector('[data-field="conferencia"]');
      const pendConf = p.situacao_conferencia === 'PENDENTE_CONFERENCIA';
      tagConf.textContent = pendConf ? 'Pendente' : 'Conferido';
      tagConf.classList.add(pendConf ? 'tag-pendente' : 'tag-conferido');

      text(row, 'vencimento', dataBR(p.vencimento));
      text(row, 'parcela', `${p.numero}/${p.total_parcelas}`);
      text(row, 'original', money(p.valorOriginal));
      text(row, 'pago', money(p.valorPago));
      text(row, 'saldo', money(p.saldoAberto));

      const tag = tr.querySelector('[data-field="situacao"]');
      tag.textContent = p.situacao;
      tag.classList.toggle('tag-urgente', p.situacao === 'VENCIDO');

      const pagar = tr.querySelector('.btn-pagar-conta');
      pagar.hidden = !pagavel;
      pagar.dataset.conta = p.conta_id;
      pagar.dataset.parcela = p.id;
      pagar.dataset.saldo = p.saldoAberto;

      if (pendConf && p.situacao !== 'CANCELADO' && tem('financeiro.contas_pagar.conferir')) {
        const btnConfLinha = document.createElement('button');
        btnConfLinha.type = 'button';
        btnConfLinha.className = 'sec btn-conferir-linha';
        btnConfLinha.textContent = 'Conferir';
        btnConfLinha.addEventListener('click', async () => {
          if (!window.confirm(`Confirmar conferência do título CP${String(p.conta_codigo).padStart(6, '0')} para liberar pagamento?`)) return;
          try {
            await api(`/api/financeiro/contas-pagar/${encodeURIComponent(p.conta_id)}/conferir`, {
              method: 'POST',
              body: JSON.stringify({ observacoes: 'Conferido na listagem de Contas a Pagar.' }),
            });
            await carregarContas();
          } catch (e) {
            alert(e.message);
          }
        });
        tr.querySelector('.acoes-tabela').prepend(btnConfLinha);
      }
      return row;
    });
    tb.replaceChildren(...rows);
    tb.querySelectorAll('.btn-detalhe-conta').forEach((b) => b.addEventListener('click', () => abrirDetalhe(b.dataset.id)));
    tb.querySelectorAll('.btn-pagar-conta').forEach((b) => b.addEventListener('click', () => abrirPagamento(b.dataset.conta, b.dataset.parcela, b.dataset.saldo)));
  }

  function novaLinhaParcela(n = 1, venc = '', valor = '') {
    const row = clone('templateParcelaForm');
    const tr = row.querySelector('tr');
    text(row, 'numero', n);
    tr.querySelector('[data-vencimento]').value = venc;
    tr.querySelector('[data-valor-parcela]').value = valor;
    const remover = tr.querySelector('[data-remover-parcela]');
    remover.disabled = n === 1;
    remover.addEventListener('click', () => { tr.remove(); renumerarParcelas(); });
    tr.querySelectorAll('input').forEach((input) => input.addEventListener('input', somarParcelas));
    return row;
  }

  function parcelasForm(lista = [{ vencimento: '', valor: '' }]) {
    $('tbodyParcelasForm').replaceChildren(...lista.map((p, i) => novaLinhaParcela(i + 1, p.vencimento, p.valor)));
    somarParcelas();
  }

  function renumerarParcelas() {
    [...$('tbodyParcelasForm').rows].forEach((r, i) => {
      r.querySelector('[data-field="numero"]').textContent = i + 1;
      r.querySelector('[data-remover-parcela]').disabled = i === 0;
    });
    somarParcelas();
  }

  function somarParcelas() {
    const n = [...$('tbodyParcelasForm').querySelectorAll('[data-valor-parcela]')].reduce((s, i) => s + Number(i.value || 0), 0);
    $('somaParcelas').textContent = 'Soma das parcelas: ' + money(n);
  }

  function aplicarCondicaoPagamento() {
    const idCond = $('condicaoPagamentoConta').value;
    const cond = (state.referencias.condicoesPagamento || []).find((c) => c.id === idCond);
    if (!cond) return;
    const totalCentavos = Math.round(Number($('valorReconhecido').value || 0) * 100);
    if (totalCentavos <= 0) return setStatus('statusConta', 'Informe o valor reconhecido antes de gerar as parcelas.', true);
    const dataBase = $('dataEmissao').value || $('dataLancamento')?.value || hoje();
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
    setStatus('statusConta', `Geradas ${lista.length} parcela(s) conforme a condição "${cond.nome}".`);
  }

  function gerarDespesaRecorrenteMensal() {
    const meses = Math.trunc(Number($('cpRepeticaoMeses')?.value || 0));
    if (!Number.isFinite(meses) || meses < 2 || meses > 36) {
      return setStatus('statusConta', 'Informe entre 2 e 36 meses para gerar a despesa fixa.', true);
    }
    const valorMensal = Number($('valorOriginal')?.value || $('valorReconhecido')?.value || 0);
    if (!Number.isFinite(valorMensal) || valorMensal <= 0) {
      return setStatus('statusConta', 'Informe o valor mensal em "Valor original (R$)" antes de gerar os meses.', true);
    }
    const dataBase = $('dataEmissao')?.value || $('dataLancamento')?.value || hoje();
    const [ano0, mes0, dia0] = dataBase.split('-').map(Number);
    const totalContrato = valorMensal * meses;
    if ($('valorOriginal')) {
      $('valorOriginal').value = totalContrato.toFixed(2);
      $('valorOriginal').dispatchEvent(new Event('input', { bubbles: true }));
    }
    const lista = [];
    for (let i = 0; i < meses; i += 1) {
      const dt = new Date(Date.UTC(ano0, (mes0 - 1) + i, 1));
      const ultimoDia = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
      dt.setUTCDate(Math.min(dia0, ultimoDia));
      lista.push({ vencimento: dt.toISOString().slice(0, 10), valor: valorMensal.toFixed(2) });
    }
    parcelasForm(lista);
    setStatus('statusConta', `Geradas ${meses} parcelas mensais de ${money(valorMensal)} (Total: ${money(totalContrato)}).`);
  }

  function aplicarPermissoesOrigemFormulario() {
    const podeCriarManual = tem('financeiro.contas_pagar.criar');
    const podeLancarNF = tem('financeiro.contas_pagar.conferir');
    const sel = $('origemConta');
    if (!sel) return;
    [...sel.options].forEach((opt) => {
      if (opt.value === 'ORDEM_DE_COMPRA') {
        opt.hidden = !podeLancarNF;
        opt.disabled = !podeLancarNF;
      } else {
        opt.hidden = !podeCriarManual;
        opt.disabled = !podeCriarManual;
      }
    });
    if (!podeCriarManual && podeLancarNF) {
      sel.value = 'ORDEM_DE_COMPRA';
    } else if (!podeLancarNF && sel.value === 'ORDEM_DE_COMPRA') {
      sel.value = 'MANUAL';
    }
  }

  function resetForm() {
    state.conta = null;
    state.editando = false;
    state.op = crypto.randomUUID();
    $('contaIdEdicao').value = '';
    $('tituloFormConta').textContent = 'Novo lançamento';
    $('btnSalvarConta').textContent = 'Salvar obrigação';
    $('origemConta').disabled = false;
    $('origemConta').value = 'MANUAL';
    aplicarPermissoesOrigemFormulario();
    $('fornecedorConta').value = '';
    $('fornecedorConta').disabled = false;
    $('favorecidoConta').value = '';
    $('descricaoConta').value = '';
    if ($('centroConta')) { $('centroConta').value = ''; $('centroConta').disabled = false; }
    if ($('categoriaConta')) $('categoriaConta').value = '';
    $('condicaoPagamentoConta').value = '';
    $('dataEmissao').value = '';
    $('dataCompetencia').value = '';
    if ($('dataLancamento')) $('dataLancamento').value = hoje();
    if ($('dataCompetencia')) {
      delete $('dataCompetencia').dataset.editadaManual;
      $('dataCompetencia').value = primeiroDiaDoMes(hoje());
    }
    $('documentoOrigem').value = '';
    $('documentoNumero').value = '';
    $('valorOriginal').value = '';
    $('descontoConta').value = '0';
    $('acrescimosConta').value = '0';
    $('valorReconhecido').value = '';
    $('valorReconhecido').readOnly = false;
    $('justificativaDivergencia').value = '';
    $('observacoesConta').value = '';
    $('btnCancelarEdicaoConta').hidden = true;
    $('listaRecebimentosNF').querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = false; });
    parcelasForm();
    alternarOrigem();
  }

  function abrirFormulario() {
    resetForm();
    if ($('painelListaContas')) $('painelListaContas').hidden = true;
    if ($('painelRelatoriosCP')) $('painelRelatoriosCP').hidden = true;
    if ($('painelDetalheConta')) $('painelDetalheConta').hidden = true;
    $('painelCadastroConta').hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function alternarOrigem() {
    if ($('origemConta').value === 'ORDEM_DE_COMPRA' && !state.editando && !tem('financeiro.contas_pagar.conferir')) {
      $('origemConta').value = 'MANUAL';
    }
    const compra = $('origemConta').value === 'ORDEM_DE_COMPRA' && !state.editando;
    $('blocoRecebimentosNF').hidden = !compra;
  }

  async function salvarConta() {
    const idConta = $('contaIdEdicao').value;
    const parcelas = [...$('tbodyParcelasForm').rows].map((r) => ({
      vencimento: r.querySelector('[data-vencimento]').value,
      valor: r.querySelector('[data-valor-parcela]').value,
    }));
    const totalParcelas = parcelas.reduce((s, p) => s + Number(p.valor || 0), 0);
    const reconhecido = Number($('valorReconhecido').value || 0);
    if (!parcelas.length || Math.round(totalParcelas * 100) !== Math.round(reconhecido * 100)) {
      return setStatus('statusConta', 'A soma das parcelas precisa corresponder ao valor reconhecido.', true);
    }

    const recebimentoIds = [...$('listaRecebimentosNF').querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value);
    const itensNF = [...($('tbodyItensNF')?.rows || [])].map((tr) => ({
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
    const primeiroItem = itensNF[0];
    const body = {
      origem: $('origemConta').value,
      recebimentoIds,
      itens: itensNF,
      condicaoPagamentoId: $('condicaoPagamentoConta').value || null,
      fornecedorId: $('fornecedorConta').value || null,
      favorecido: $('favorecidoConta').value,
      descricao: $('descricaoConta').value,
      categoriaId: $('categoriaConta')?.value || null,
      centroCustoId: $('centroConta')?.value || primeiroItem?.centroCustoId || null,
      dataEmissao: $('dataEmissao').value || null,
      dataCompetencia: $('dataCompetencia').value || null,
      dataLancamento: hoje(),
      documentoOrigem: $('documentoOrigem').value,
      documentoNumero: $('documentoNumero').value,
      valorOriginal: $('valorOriginal').value,
      desconto: $('descontoConta').value || '0',
      acrescimos: $('acrescimosConta').value || '0',
      valorReconhecido: $('valorReconhecido').value,
      justificativaDivergencia: $('justificativaDivergencia').value,
      observacoes: $('observacoesConta').value,
      parcelas,
      vencimento: parcelas[0]?.vencimento,
    };
    if (idConta && (state.conta?.parcelas?.length !== 1 || parcelas.length !== 1)) {
      delete body.valorOriginal;
      delete body.desconto;
      delete body.acrescimos;
      delete body.valorReconhecido;
    }
    if (idConta) {
      body.justificativa = window.prompt('Justifique a alteração para o histórico:') || '';
    } else {
      body.operacaoId = state.op;
    }
    const btn = $('btnSalvarConta');
    btn.disabled = true;
    try {
      if (idConta) {
        await api('/api/financeiro/contas-pagar/' + encodeURIComponent(idConta), { method: 'PUT', body: JSON.stringify(body) });
      } else {
        await api('/api/financeiro/contas-pagar', { method: 'POST', body: JSON.stringify(body) });
        state.op = crypto.randomUUID();
      }
      setStatus('statusConta', idConta ? 'Título atualizado.' : 'Obrigação cadastrada.');
      $('painelCadastroConta').hidden = true;
      if ($('painelListaContas') && tem('financeiro.contas_pagar.visualizar')) $('painelListaContas').hidden = false;
      await Promise.all([carregarContas(), carregarReferencias()]);
    } catch (e) {
      setStatus('statusConta', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function abrirDetalhe(id) {
    try {
      const r = await api('/api/financeiro/contas-pagar/' + encodeURIComponent(id));
      const conta = r.conta;
      state.conta = conta;
      $('tituloDetalheConta').textContent = `Conta a Pagar ${conta.numero} — ${conta.fornecedor || conta.favorecido}`;
      $('subDetalheConta').textContent = `${conta.origem} · ${conta.descricao} · Saldo ${money(conta.saldoAberto)}`;
      const detalhe = clone('templateDetalheConta');
      text(detalhe, 'valorOriginal', money(conta.valor_original_centavos / 100));
      text(detalhe, 'valorReconhecido', money(conta.valor_reconhecido_centavos / 100));
      text(detalhe, 'saldo', money(conta.saldoAberto));
      text(detalhe, 'documento', conta.documento_numero || '—');
      text(detalhe, 'conferencia', conta.situacao_conferencia === 'CONFERIDO' ? `Conferido (${conta.conferido_por_nome || '—'})` : 'Pendente de conferência');
      const recTexto = (conta.recebimentos || []).length
        ? conta.recebimentos.map((rc) => rc.ordem_numero).join(', ')
        : conta.ordem_codigo ? `OC${String(conta.ordem_codigo).padStart(6, '0')}` : '—';
      text(detalhe, 'ordem', recTexto);

      const podePagar = tem('financeiro.contas_pagar.pagar') && conta.situacao_conferencia === 'CONFERIDO' && conta.status !== 'CANCELADO';
      const podeEstornar = tem('financeiro.contas_pagar.estornar');
      const parcelas = conta.parcelas.map((parcela) => {
        const linha = clone('templateParcelaDetalhe');
        text(linha, 'parcela', `${parcela.numero}/${parcela.total_parcelas}`);
        text(linha, 'vencimento', dataBR(parcela.vencimento));
        text(linha, 'original', money(parcela.valorOriginal));
        text(linha, 'pago', money(parcela.valorPago));
        text(linha, 'saldo', money(parcela.saldoAberto));
        text(linha, 'situacao', parcela.status === 'PAGO' ? 'PAGO' : parcela.vencida ? 'VENCIDO' : parcela.status);
        const botao = linha.querySelector('.btn-pagar-detalhe');
        botao.hidden = !(podePagar && parcela.saldoAberto > 0);
        botao.dataset.parcela = parcela.id;
        botao.dataset.saldo = parcela.saldoAberto;
        return linha;
      });
      const listaItens = detalhe.querySelector('[data-list="itens"]');
      if (listaItens) {
        if ((conta.itens || []).length) {
          listaItens.replaceChildren(...conta.itens.map((it) => {
            const tr = document.createElement('tr');
            tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td>';
            tr.children[0].textContent = it.descricao_item;
            tr.children[1].textContent = `${Number(it.quantidade_micros || 0) / 1000000} ${it.unidade_medida || ''} · ${money((it.subtotal_centavos || 0) / 100)}`;
            tr.children[2].textContent = it.categoria_produto_nome || '—';
            tr.children[3].textContent = it.centro_custo_nome || '—';
            tr.children[4].textContent = it.tipo_fluxo === 'CREDITO' ? 'Crédito' : 'Débito';
            tr.children[5].textContent = it.grupo_caixa_nome || '—';
            return tr;
          }));
        } else {
          showEmpty(listaItens, 6, 'Sem itens detalhados.');
        }
      }

      detalhe.querySelector('[data-list="parcelas"]').replaceChildren(...parcelas);

      const pagamentos = conta.pagamentos.map((pagamento) => {
        const linha = clone('templatePagamentoDetalhe');
        text(linha, 'data', `${dataBR(pagamento.data_pagamento)} (reg. ${new Date(pagamento.criado_em).toLocaleString('pt-BR')})`);
        text(linha, 'tipo', pagamento.tipo);
        text(linha, 'valor', `${pagamento.tipo === 'ESTORNO' ? '−' : ''}${money(pagamento.valor_centavos / 100)}`);
        text(linha, 'forma', pagamento.forma_pagamento);
        text(linha, 'documento', pagamento.documento || '—');
        text(linha, 'usuario', pagamento.usuario_nome);
        const botao = linha.querySelector('.btn-estornar-detalhe');
        botao.hidden = !(podeEstornar && pagamento.tipo === 'PAGAMENTO' && !conta.pagamentos.some((item) => item.pagamento_original_id === pagamento.id));
        botao.dataset.id = pagamento.id;
        return linha;
      });
      const listaPagamentos = detalhe.querySelector('[data-list="pagamentos"]');
      if (pagamentos.length) listaPagamentos.replaceChildren(...pagamentos);
      else showEmpty(listaPagamentos, 7, 'Ainda não há pagamentos.');

      const historico = conta.historico.map((item) => {
        const linha = clone('templateHistoricoDetalhe');
        text(linha, 'data', new Date(item.criado_em).toLocaleString('pt-BR'));
        text(linha, 'evento', item.evento);
        text(linha, 'usuario', item.usuario_nome);
        text(linha, 'justificativa', item.justificativa || '—');
        text(linha, 'dados', item.dados_novos || '');
        return linha;
      });
      detalhe.querySelector('[data-list="historico"]').replaceChildren(...historico);

      $('conteudoDetalheConta').replaceChildren(detalhe);
      $('conteudoDetalheConta').querySelectorAll('.btn-pagar-detalhe').forEach((button) => button.addEventListener('click', () => abrirPagamento(conta.id, button.dataset.parcela, button.dataset.saldo)));
      $('conteudoDetalheConta').querySelectorAll('.btn-estornar-detalhe').forEach((button) => button.addEventListener('click', () => estornar(conta.id, button.dataset.id)));
      $('btnConferirConta').hidden = !tem('financeiro.contas_pagar.conferir') || conta.status === 'CANCELADO' || conta.situacao_conferencia === 'CONFERIDO';
      $('btnEditarConta').hidden = !tem('financeiro.contas_pagar.editar') || conta.status === 'CANCELADO';
      $('btnCancelarConta').hidden = !tem('financeiro.contas_pagar.cancelar') || conta.status === 'CANCELADO';
      $('painelDetalheConta').hidden = false;
      $('painelDetalheConta').scrollIntoView({ behavior: 'smooth' });
    } catch (e) { alert(e.message); }
  }

  async function conferirAtual() {
    if (!state.conta) return;
    const obs = window.prompt(`Confirmar conferência financeira/fiscal de ${state.conta.numero}?\nObservação (opcional):`, '');
    if (obs === null) return;
    try {
      await api(`/api/financeiro/contas-pagar/${encodeURIComponent(state.conta.id)}/conferir`, {
        method: 'POST',
        body: JSON.stringify({ observacoes: obs }),
      });
      await Promise.all([carregarContas(), abrirDetalhe(state.conta.id)]);
    } catch (e) { alert(e.message); }
  }

  function abrirPagamento(contaId, parcelaId, saldo) {
    $('pagamentoContaId').value = contaId;
    $('pagamentoParcelaId').value = parcelaId;
    $('valorPagamento').value = Number(saldo).toFixed(2);
    $('jurosPagamento').value = '0';
    $('multaPagamento').value = '0';
    $('descontoPagamento').value = '0';
    $('dataPagamento').value = hoje();
    setStatus('statusPagamento', '');
    $('dialogPagamento').showModal();
  }

  async function confirmarPagamento() {
    const contaId = $('pagamentoContaId').value;
    const body = {
      operacaoId: crypto.randomUUID(),
      valor: $('valorPagamento').value,
      juros: $('jurosPagamento').value || '0',
      multa: $('multaPagamento').value || '0',
      desconto: $('descontoPagamento').value || '0',
      dataPagamento: $('dataPagamento').value,
      formaPagamento: $('formaPagamento').value,
      contaBancariaId: $('contaBancariaPagamento').value || null,
      documento: $('documentoPagamento').value,
      observacoes: $('observacoesPagamento').value,
    };
    const btn = $('btnConfirmarPagamento');
    btn.disabled = true;
    try {
      await api(`/api/financeiro/contas-pagar/${encodeURIComponent(contaId)}/parcelas/${encodeURIComponent($('pagamentoParcelaId').value)}/pagamentos`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      $('dialogPagamento').close();
      await Promise.all([carregarContas(), abrirDetalhe(contaId)]);
    } catch (e) {
      setStatus('statusPagamento', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  function abrirPagamentoLote() {
    const selecionados = [...$('tbodyContasPagar').querySelectorAll('.chk-item-lote:checked')]
      .map((cb) => state.parcelasAtuais.find((p) => p.id === cb.dataset.parcela))
      .filter(Boolean);
    if (!selecionados.length) return alert('Selecione ao menos uma parcela conferida e em aberto para pagar em lote.');

    const tbody = $('tbodyLoteResumo');
    tbody.replaceChildren(...selecionados.map((p) => {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td></td><td></td><td></td><td></td><td><input type="number" min="0.01" step="0.01" class="input-lote-valor" style="width:100px;padding:4px;" /></td>';
      tr.children[0].textContent = `${p.fornecedor || p.favorecido} (CP${String(p.conta_codigo).padStart(6, '0')})`;
      tr.children[1].textContent = `${p.numero}/${p.total_parcelas}`;
      tr.children[2].textContent = dataBR(p.vencimento);
      tr.children[3].textContent = money(p.saldoAberto);
      const inp = tr.querySelector('.input-lote-valor');
      inp.value = Number(p.saldoAberto).toFixed(2);
      inp.max = Number(p.saldoAberto).toFixed(2);
      inp.dataset.conta = p.conta_id;
      inp.dataset.parcela = p.id;
      inp.addEventListener('input', atualizarTotalLote);
      return tr;
    }));
    $('dataPagamentoLote').value = hoje();
    setStatus('statusPagamentoLote', '');
    atualizarTotalLote();
    $('dialogPagamentoLote').showModal();
  }

  function atualizarTotalLote() {
    const total = [...$('tbodyLoteResumo').querySelectorAll('.input-lote-valor')].reduce((s, inp) => s + Number(inp.value || 0), 0);
    $('totalLoteResumo').textContent = money(total);
  }

  async function confirmarPagamentoLote() {
    const itens = [...$('tbodyLoteResumo').querySelectorAll('.input-lote-valor')].map((inp) => ({
      contaId: inp.dataset.conta,
      parcelaId: inp.dataset.parcela,
      valor: inp.value,
    }));
    const btn = $('btnConfirmarPagamentoLote');
    btn.disabled = true;
    try {
      await api('/api/financeiro/contas-pagar/pagamentos-lote', {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: crypto.randomUUID(),
          dataPagamento: $('dataPagamentoLote').value,
          formaPagamento: $('formaPagamentoLote').value,
          contaBancariaId: $('contaBancariaLote').value || null,
          documento: $('documentoLote').value,
          observacoes: $('observacoesLote').value,
          itens,
        }),
      });
      $('dialogPagamentoLote').close();
      await carregarContas();
      if (state.conta) await abrirDetalhe(state.conta.id);
    } catch (e) {
      setStatus('statusPagamentoLote', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function estornar(idConta, idPagamento) {
    const justificativa = window.prompt('Justificativa obrigatória para estornar este pagamento:');
    if (!justificativa || justificativa.trim().length < 5) return;
    try {
      await api(`/api/financeiro/contas-pagar/${encodeURIComponent(idConta)}/pagamentos/${encodeURIComponent(idPagamento)}/estorno`, {
        method: 'POST',
        body: JSON.stringify({ operacaoId: crypto.randomUUID(), justificativa }),
      });
      await Promise.all([carregarContas(), abrirDetalhe(idConta)]);
    } catch (e) { alert(e.message); }
  }

  async function cancelar() {
    if (!state.conta) return;
    const justificativa = window.prompt('Justificativa obrigatória para cancelar este título:');
    if (!justificativa || justificativa.trim().length < 5) return;
    try {
      await api(`/api/financeiro/contas-pagar/${encodeURIComponent(state.conta.id)}/cancelar`, {
        method: 'POST',
        body: JSON.stringify({ justificativa }),
      });
      await Promise.all([carregarContas(), abrirDetalhe(state.conta.id)]);
    } catch (e) { alert(e.message); }
  }

  function editar() {
    const c = state.conta;
    if (!c) return;
    resetForm();
    state.conta = c;
    state.editando = true;
    $('contaIdEdicao').value = c.id;
    $('tituloFormConta').textContent = 'Editar título ' + c.numero;
    $('btnSalvarConta').textContent = 'Salvar alterações';
    $('origemConta').value = c.origem;
    $('origemConta').disabled = true;
    $('fornecedorConta').value = c.fornecedor_id || '';
    $('fornecedorConta').disabled = Boolean(c.ordem_compra_id);
    $('favorecidoConta').value = c.favorecido || '';
    $('descricaoConta').value = c.descricao;
    if ($('centroConta')) {
      $('centroConta').value = c.centro_custo_id || '';
      $('centroConta').disabled = Boolean(c.ordem_compra_id);
    }
    if ($('categoriaConta')) $('categoriaConta').value = c.categoria_id || '';
    $('dataEmissao').value = c.data_emissao || '';
    $('dataCompetencia').value = c.data_competencia || '';
    if ($('dataLancamento')) $('dataLancamento').value = c.data_lancamento || hoje();
    const docVal = c.documento_origem || '';
    if (docVal && ![...$('documentoOrigem').options].some((o) => o.value === docVal)) {
      $('documentoOrigem').appendChild(new Option(docVal, docVal));
    }
    $('documentoOrigem').value = docVal;
    $('documentoNumero').value = c.documento_numero || '';
    $('descontoConta').value = (c.desconto_centavos / 100).toFixed(2);
    $('acrescimosConta').value = (c.acrescimos_centavos / 100).toFixed(2);
    $('observacoesConta').value = c.observacoes || '';
    $('valorOriginal').value = (c.valor_original_centavos / 100).toFixed(2);
    $('valorReconhecido').value = (c.valor_reconhecido_centavos / 100).toFixed(2);
    $('valorOriginal').disabled = c.parcelas.length !== 1;
    $('valorReconhecido').readOnly = c.parcelas.length !== 1;
    $('justificativaDivergencia').value = '';
    parcelasForm(c.parcelas.map((p) => ({ vencimento: p.vencimento, valor: p.valorOriginal.toFixed(2) })));
    $('btnCancelarEdicaoConta').hidden = false;
    alternarOrigem();
    if ($('painelListaContas')) $('painelListaContas').hidden = true;
    if ($('painelRelatoriosCP')) $('painelRelatoriosCP').hidden = true;
    if ($('painelDetalheConta')) $('painelDetalheConta').hidden = true;
    $('painelCadastroConta').hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function gerarRelatorioGerencial() {
    const p = new URLSearchParams({
      tipo: $('relTipoCP').value,
      dataInicial: $('relDataIniCP').value,
      dataFinal: $('relDataFimCP').value,
    });
    setStatus('statusRelatorioCP', 'Gerando relatório...');
    try {
      const r = await api('/api/financeiro/contas-pagar/relatorios?' + p.toString());
      const linhas = r.linhas || r.parcelas || [];
      const thead = $('theadRelatorioCP');
      const tbody = $('tbodyRelatorioCP');
      if (!linhas.length) {
        thead.innerHTML = '';
        showEmpty(tbody, 1, 'Nenhum registro encontrado para o período.');
        return setStatus('statusRelatorioCP', '0 registro(s).');
      }
      const cols = Object.keys(linhas[0]).filter((k) => !['id', 'conta_id', 'fornecedor_id', 'centro_custo_id', 'categoria_id'].includes(k) && !k.endsWith('_centavos'));
      const trH = document.createElement('tr');
      cols.forEach((c) => { const th = document.createElement('th'); th.textContent = c; trH.append(th); });
      thead.replaceChildren(trH);
      tbody.replaceChildren(...linhas.map((item) => {
        const tr = document.createElement('tr');
        cols.forEach((c) => {
          const td = document.createElement('td');
          const v = item[c];
          td.textContent = typeof v === 'number' && /(valor|saldo|total|original|pago)/i.test(c) ? money(v) : (v ?? '—');
          tr.append(td);
        });
        return tr;
      }));
      setStatus('statusRelatorioCP', `${linhas.length} registro(s) exibido(s).`);
    } catch (e) {
      setStatus('statusRelatorioCP', e.message, true);
    }
  }

  async function exportarRelatorioCP() {
    const p = new URLSearchParams({
      tipo: $('relTipoCP').value,
      dataInicial: $('relDataIniCP').value,
      dataFinal: $('relDataFimCP').value,
    });
    const resp = await fetch('/api/financeiro/contas-pagar/relatorios/exportar?' + p.toString(), {
      headers: { 'x-session-token': token() },
    });
    if (!resp.ok) {
      const d = await resp.json().catch(() => ({}));
      return setStatus('statusRelatorioCP', d.error || 'Sem permissão para exportar.', true);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `relatorio-contas-pagar-${$('relTipoCP').value.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  $('origemConta').addEventListener('change', alternarOrigem);
  $('condicaoPagamentoConta').addEventListener('change', () => {
    if ($('condicaoPagamentoConta').value) aplicarCondicaoPagamento();
  });
  $('btnAplicarCondicao').addEventListener('click', aplicarCondicaoPagamento);
  $('btnGerarRecorrenciaCp')?.addEventListener('click', gerarDespesaRecorrenteMensal);
  $('btnNovoTitulo').addEventListener('click', abrirFormulario);
  $('btnFecharFormConta').addEventListener('click', () => {
    $('painelCadastroConta').hidden = true;
    if ($('painelListaContas') && tem('financeiro.contas_pagar.visualizar')) $('painelListaContas').hidden = false;
  });
  $('btnSalvarConta').addEventListener('click', salvarConta);
  $('btnCancelarEdicaoConta').addEventListener('click', resetForm);
  $('btnAdicionarParcela').addEventListener('click', () => { $('tbodyParcelasForm').append(novaLinhaParcela($('tbodyParcelasForm').rows.length + 1)); renumerarParcelas(); });
  $('btnFecharDetalheConta').addEventListener('click', () => { $('painelDetalheConta').hidden = true; });
  $('btnConferirConta').addEventListener('click', conferirAtual);
  $('btnEditarConta').addEventListener('click', editar);
  $('btnCancelarConta').addEventListener('click', cancelar);
  $('btnConfirmarPagamento').addEventListener('click', confirmarPagamento);
  $('btnPagarLote').addEventListener('click', abrirPagamentoLote);
  $('btnConfirmarPagamentoLote').addEventListener('click', confirmarPagamentoLote);
  $('chkTodosLote').addEventListener('change', (e) => {
    $('tbodyContasPagar').querySelectorAll('.chk-item-lote').forEach((cb) => { if (!cb.disabled) cb.checked = e.target.checked; });
  });
  $('btnFiltrarContas').addEventListener('click', carregarContas);
  $('btnVencendoHojeCP')?.addEventListener('click', () => {
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    $('filtroDataInicial').value = hoje;
    $('filtroDataFinal').value = hoje;
    if (['PAGO', 'CANCELADO', 'VENCIDO'].includes($('filtroStatus').value)) {
      $('filtroStatus').value = '';
    }
    carregarContas();
  });
  ['filtroBusca', 'filtroDataInicial', 'filtroDataFinal'].forEach((id) => {
    $(id)?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        carregarContas();
      }
    });
  });
  $('btnLimparContas').addEventListener('click', () => {
    ['filtroBusca', 'filtroStatus', 'filtroConferencia', 'filtroOrigem', 'filtroFornecedor', 'filtroCentro', 'filtroCategoria', 'filtroDataInicial', 'filtroDataFinal'].forEach((i) => { $(i).value = ''; });
    $('filtroOrdenacao').value = 'vencimento';
    carregarContas();
  });
  $('btnAbrirRelatorios').addEventListener('click', () => {
    if ($('painelListaContas')) $('painelListaContas').hidden = true;
    if ($('painelCadastroConta')) $('painelCadastroConta').hidden = true;
    if ($('painelDetalheConta')) $('painelDetalheConta').hidden = true;
    $('painelRelatoriosCP').hidden = false;
    gerarRelatorioGerencial();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('btnFecharRelatorios').addEventListener('click', () => {
    $('painelRelatoriosCP').hidden = true;
    if ($('painelListaContas') && tem('financeiro.contas_pagar.visualizar')) $('painelListaContas').hidden = false;
  });
  $('btnGerarRelatorioCP').addEventListener('click', gerarRelatorioGerencial);
  $('btnImprimirRelatorioCP').addEventListener('click', () => window.print());
  $('btnExportarRelatorioCP').addEventListener('click', exportarRelatorioCP);
  $('btnGerarRecorrenciaCP')?.addEventListener('click', async () => {
    const mesPadrao = new Date().toISOString().slice(0, 7);
    const comp = window.prompt('Informe a competência (AAAA-MM) para gerar as despesas fixas recorrentes:', mesPadrao);
    if (!comp) return;
    const btn = $('btnGerarRecorrenciaCP');
    btn.disabled = true;
    try {
      const r = await api('/api/financeiro/contas-pagar/gerar-recorrencia', {
        method: 'POST',
        body: JSON.stringify({ competencia: comp.trim() }),
      });
      const msg = `Competência ${r.competencia}: ${r.geradas} despesa(s) gerada(s)${r.jaExistentes ? ` (${r.jaExistentes} já existente(s))` : ''}.`;
      setStatus('statusConta', msg);
      window.erpToast?.(msg, 'sucesso');
      await carregarContas();
    } catch (e) {
      setStatus('statusConta', e.message, true);
      window.erpToast?.(e.message, 'erro');
    } finally {
      btn.disabled = false;
    }
  });

  $('valorOriginal').addEventListener('input', () => {
    const v = Number($('valorOriginal').value || 0) - Number($('descontoConta').value || 0) + Number($('acrescimosConta').value || 0);
    if (!$('valorReconhecido').readOnly) $('valorReconhecido').value = Math.max(0, v).toFixed(2);
  });
  $('dataEmissao').addEventListener('change', atualizarCompetenciaAutomatica);
  $('dataEmissao').addEventListener('input', atualizarCompetenciaAutomatica);
  $('dataCompetencia').addEventListener('input', () => { $('dataCompetencia').dataset.editadaManual = '1'; });
  $('descontoConta').addEventListener('input', () => $('valorOriginal').dispatchEvent(new Event('input')));
  $('acrescimosConta').addEventListener('input', () => $('valorOriginal').dispatchEvent(new Event('input')));

  if (!token()) { location.replace('/login.html'); return; }
  api('/api/auth/me').then((x) => {
    state.usuario = x.usuario;
    if (!tem('financeiro.contas_pagar.visualizar')) $('painelListaContas').hidden = true;
    const btnNovo = $('btnNovoTitulo');
    if (btnNovo) btnNovo.hidden = !(tem('financeiro.contas_pagar.criar') || tem('financeiro.contas_pagar.conferir'));
    aplicarPermissoesOrigemFormulario();
    carregarReferencias().then(carregarContas).catch((e) => setStatus('statusConta', e.message, true));
  }).catch(() => location.replace('/login.html'));
})();
