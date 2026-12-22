(function () {
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  const el = (id) => document.getElementById(id);
  const fmt = (c) => (c === null || c === undefined ? '—' : (Number(c) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
  const fmtDataBr = (iso) => {
    const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || '—');
  };

  if (!sessionStorage.getItem(CHAVE_SESSAO)) {
    window.location.replace('/login.html');
    return;
  }

  let itensCache = [];
  let todosProdutosCache = [];
  let itemSelecionado = null;
  let exclusaoPendente = null;

  function ativarAba(aba) {
    const mapa = {
      edicao: { sec: el('painelEdicaoMargem'), btn: el('tabBtnEdicao') },
      tabela: { sec: el('painelTabelaMargens'), btn: el('tabBtnTabela') },
      historico: { sec: el('painelHistoricoMargem'), btn: el('tabBtnHistorico') },
    };
    if (aba === 'edicao' && mapa.edicao.sec?.hidden && mapa.edicao.btn?.style?.display === 'none') {
      aba = 'tabela';
    }
    for (const [chave, obj] of Object.entries(mapa)) {
      const ativo = chave === aba;
      if (obj.sec) obj.sec.hidden = !ativo;
      if (obj.btn) obj.btn.classList.toggle('sec', !ativo);
    }
  }

  function statusMsg(targetId, msg, erro = false) {
    const n = el(targetId);
    if (!n) return;
    n.textContent = msg || '';
    n.classList.toggle('status-erro', Boolean(erro));
  }

  async function api(url, opts = {}) {
    const token = sessionStorage.getItem(CHAVE_SESSAO) || '';
    if (!token) {
      window.location.replace('/login.html');
      throw new Error('Sessão não autenticada.');
    }
    const headers = { ...(opts.headers || {}), 'x-session-token': token };
    if (opts.body) headers['Content-Type'] = 'application/json';
    const resp = await fetch(url, { ...opts, headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ok === false) {
      if (resp.status === 401) window.location.replace('/login.html');
      throw new Error(data.error || `Erro HTTP ${resp.status}`);
    }
    return data;
  }

  function calcularPrevia() {
    if (!itemSelecionado) {
      el('mlCustoMedio').textContent = '—';
      el('mlOrigemCusto').textContent = '—';
      el('mlPrecoVendaPreview').textContent = '—';
      return;
    }
    const manualStr = String(el('mlPrecoBaseManual').value || '').trim().replace(',', '.');
    const manualNum = Number(manualStr);
    const manualCentavos = manualStr && Number.isFinite(manualNum) && manualNum > 0 ? Math.round(manualNum * 100) : null;

    const custoBase = itemSelecionado.custoMedioCentavos !== null
      ? itemSelecionado.custoMedioCentavos
      : manualCentavos;

    const origemTexto = itemSelecionado.custoMedioCentavos !== null
      ? `Média de ${itemSelecionado.qtdNotas} nota(s) de entrada`
      : (manualCentavos ? 'Preço base manual (sem NF)' : 'Sem nota de entrada (informe Preço Base)');

    el('mlCustoMedio').textContent = custoBase ? fmt(custoBase) : '—';
    el('mlOrigemCusto').textContent = origemTexto;

    const margem = Number(String(el('mlMargemPercentual').value || '0').replace(',', '.'));
    if (custoBase && Number.isFinite(margem) && margem >= 0) {
      const precoVenda = Math.round(custoBase * (1 + margem / 100));
      el('mlPrecoVendaPreview').textContent = fmt(precoVenda);
    } else {
      el('mlPrecoVendaPreview').textContent = '—';
    }
  }

  function renderNotas(item) {
    const box = el('mlBoxNotas');
    const ul = el('mlNotasLista');
    ul.replaceChildren();
    if (!item || !item.notas || !item.notas.length) {
      box.hidden = true;
      return;
    }
    for (const n of item.notas) {
      const li = document.createElement('li');
      li.textContent = `${n.documento} (${n.dataEntrada || 's/ data'}) — ${fmt(n.valorUnitarioCentavos)}`;
      ul.appendChild(li);
    }
    box.hidden = false;
  }

  function renderHistoricoVazio(msg) {
    const tb = el('tbodyMargemHistorico');
    if (!tb) return;
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 10;
    td.textContent = msg;
    tr.appendChild(td);
    tb.replaceChildren(tr);
  }

  async function carregarHistorico() {
    statusMsg('statusHistoricoMargens', 'Carregando...');
    try {
      const params = new URLSearchParams();
      const produtoId = el('histFiltroProduto')?.value || '';
      const busca = el('histFiltroBusca')?.value.trim() || '';
      if (produtoId) params.set('produtoId', produtoId);
      if (busca) params.set('busca', busca);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const { historico } = await api(`/api/cadastros/margens-lucro-historico${qs}`);
      const tb = el('tbodyMargemHistorico');
      if (!historico || !historico.length) {
        renderHistoricoVazio('Nenhuma alteração registrada no histórico para os filtros informados.');
        statusMsg('statusHistoricoMargens', '');
        return;
      }
      const linhas = historico.map((h) => {
        const tr = document.createElement('tr');
        const produtoLabel = h.produto_codigo && h.produto_nome
          ? `${h.produto_codigo} - ${h.produto_nome}`
          : (h.produto_nome || h.produto_id || '—');
        const cells = [
          String(h.criado_em || '').replace('T', ' ').slice(0, 19),
          produtoLabel,
          fmt(h.custo_base_centavos),
          h.origem_custo === 'NOTAS_ENTRADA' ? `NF (${h.qtd_notas_utilizadas})` : 'Manual',
          h.margem_percentual_anterior !== null && h.margem_percentual_anterior !== undefined ? `${Number(h.margem_percentual_anterior).toFixed(2)}%` : '—',
          `${Number(h.margem_percentual_nova).toFixed(2)}%`,
          fmt(h.preco_venda_centavos),
          fmtDataBr(h.data_vigencia),
          h.usuario_nome || '—',
        ];
        for (const c of cells) {
          const td = document.createElement('td');
          td.textContent = c;
          tr.appendChild(td);
        }
        const tdAcao = document.createElement('td');
        tdAcao.dataset.permissao = 'cadastros.margem_lucro.gerenciar';
        const btnExc = document.createElement('button');
        btnExc.type = 'button';
        btnExc.className = 'sec';
        btnExc.textContent = 'Excluir';
        btnExc.style.width = 'auto';
        btnExc.style.margin = '0';
        btnExc.addEventListener('click', () => {
          abrirModalExclusaoHistorico(h.produto_id, h);
        });
        tdAcao.appendChild(btnExc);
        tr.appendChild(tdAcao);
        return tr;
      });
      tb.replaceChildren(...linhas);
      statusMsg('statusHistoricoMargens', '');
      if (typeof window.aplicarPermissoesUi === 'function') window.aplicarPermissoesUi();
    } catch (e) {
      statusMsg('statusHistoricoMargens', e.message || 'Erro ao carregar histórico.', true);
      renderHistoricoVazio('Não foi possível carregar o histórico de alterações.');
    }
  }

  async function selecionarProduto(produtoId) {
    if (!produtoId) {
      itemSelecionado = null;
      el('mlBoxNotas').hidden = true;
      el('mlBoxProgramada').hidden = true;
      calcularPrevia();
      return;
    }
    statusMsg('statusFormMargem', '');
    const { item } = await api(`/api/cadastros/margens-lucro/${encodeURIComponent(produtoId)}`);
    itemSelecionado = item;
    el('mlProdutoSelect').value = item.produtoId;
    el('mlMargemPercentual').value = item.margemPercentual !== null ? Number(item.margemPercentual).toFixed(2) : '0.00';
    el('mlPrecoBaseManual').value = item.precoBaseManualCentavos ? (item.precoBaseManualCentavos / 100).toFixed(2) : '';
    el('mlDataVigencia').value = item.dataVigenciaProgramada || '';

    const boxProg = el('mlBoxProgramada');
    if (item.margemProgramadaPercentual !== null && item.dataVigenciaProgramada) {
      boxProg.hidden = false;
      el('mlProgramadaInfo').textContent = `${Number(item.margemProgramadaPercentual).toFixed(2)}% (${fmt(item.precoVendaProgramadoCentavos)}) em ${fmtDataBr(item.dataVigenciaProgramada)}`;
    } else {
      boxProg.hidden = true;
    }
    renderNotas(item);
    calcularPrevia();
  }

  function preencherSelectProdutos(itens, apenasForm = false) {
    const alvos = apenasForm
      ? [['mlProdutoSelect', 'Selecione um produto...']]
      : [['mlProdutoSelect', 'Selecione um produto...'], ['histFiltroProduto', 'Todos os produtos']];
    for (const [id, padrao] of alvos) {
      const sel = el(id);
      if (!sel) continue;
      const atual = sel.value;
      sel.replaceChildren();
      const opt0 = document.createElement('option');
      opt0.value = '';
      opt0.textContent = padrao;
      sel.appendChild(opt0);
      for (const it of itens) {
        const opt = document.createElement('option');
        opt.value = it.produtoId;
        opt.textContent = `${it.codigoProduto} - ${it.nomeProduto} (${it.unidadeMedida})`;
        sel.appendChild(opt);
      }
      if (atual && itens.some((x) => x.produtoId === atual)) sel.value = atual;
    }
  }

  function filtrarSelectProdutoForm(selecionarSeUnico = false) {
    const termo = String(el('mlBuscaProdutoForm')?.value || '').trim().toLowerCase();
    const base = todosProdutosCache.length ? todosProdutosCache : itensCache;
    const filtrados = !termo
      ? base
      : base.filter((it) =>
          String(it.codigoProduto || '').toLowerCase().includes(termo)
          || String(it.nomeProduto || '').toLowerCase().includes(termo)
        );
    preencherSelectProdutos(filtrados, true);
    if (selecionarSeUnico && filtrados.length >= 1) {
      const exato = filtrados.find((it) => String(it.codigoProduto || '').toLowerCase() === termo);
      const escolhido = exato || (filtrados.length === 1 ? filtrados[0] : filtrados[0]);
      if (escolhido) {
        el('mlProdutoSelect').value = escolhido.produtoId;
        selecionarProduto(escolhido.produtoId).catch((e) => statusMsg('statusFormMargem', e.message, true));
      }
    }
  }

  function renderTabela(itens) {
    const tb = el('tbodyMargens');
    if (!itens.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 9;
      td.textContent = 'Nenhum produto ativo encontrado.';
      tr.appendChild(td);
      tb.replaceChildren(tr);
      return;
    }
    const linhas = itens.map((it) => {
      const tr = document.createElement('tr');
      const origemTxt = it.origemCusto === 'NOTAS_ENTRADA'
        ? `Média ${it.qtdNotas} NF(s)`
        : (it.origemCusto === 'MANUAL' ? 'Base Manual' : 'Sem custo');
      const cols = [
        it.codigoProduto,
        it.nomeProduto,
        it.unidadeMedida,
        fmt(it.custoBaseCentavos),
        origemTxt,
        it.margemPercentual !== null ? `${Number(it.margemPercentual).toFixed(2)}%` : 'Não definida',
        fmt(it.precoVendaCentavos),
        it.margemProgramadaPercentual !== null && it.dataVigenciaProgramada
          ? `${Number(it.margemProgramadaPercentual).toFixed(2)}% em ${fmtDataBr(it.dataVigenciaProgramada)}`
          : '—',
      ];
      for (const c of cols) {
        const td = document.createElement('td');
        td.textContent = c;
        tr.appendChild(td);
      }
      const tdAcao = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sec';
      btn.textContent = 'Editar';
      btn.style.width = 'auto';
      btn.style.margin = '0';
      btn.addEventListener('click', () => {
        ativarAba('edicao');
        selecionarProduto(it.produtoId).catch((e) => statusMsg('statusFormMargem', e.message, true));
      });
      tdAcao.appendChild(btn);
      tr.appendChild(tdAcao);
      return tr;
    });
    tb.replaceChildren(...linhas);
  }

  function aplicarFiltrosTabela() {
    const busca = String(el('mlFiltroBusca')?.value || '').trim().toLowerCase();
    const filtroMargem = el('mlFiltroMargem')?.value || 'TODAS';
    const filtroOrigem = el('mlFiltroOrigem')?.value || 'TODAS';

    const filtrados = itensCache.filter((it) => {
      if (busca) {
        const cod = String(it.codigoProduto || '').toLowerCase();
        const nom = String(it.nomeProduto || '').toLowerCase();
        if (!cod.includes(busca) && !nom.includes(busca)) return false;
      }
      if (filtroMargem === 'ZERADA') {
        if (it.margemPercentual !== null && it.margemPercentual !== undefined && Number(it.margemPercentual) !== 0) return false;
      } else if (filtroMargem === 'COM_MARGEM') {
        if (it.margemPercentual === null || it.margemPercentual === undefined || Number(it.margemPercentual) <= 0) return false;
      } else if (filtroMargem === 'SEM_PRECO') {
        if (it.precoVendaCentavos !== null && it.precoVendaCentavos !== undefined && Number(it.precoVendaCentavos) > 0) return false;
      } else if (filtroMargem === 'PROGRAMADA') {
        if (it.margemProgramadaPercentual === null || !it.dataVigenciaProgramada) return false;
      }
      if (filtroOrigem !== 'TODAS') {
        const origem = it.origemCusto === 'NOTAS_ENTRADA'
          ? 'NOTAS_ENTRADA'
          : (it.origemCusto === 'MANUAL' ? 'MANUAL' : 'SEM_CUSTO');
        if (origem !== filtroOrigem) return false;
      }
      return true;
    });

    renderTabela(filtrados);
    statusMsg('statusListaMargens', `${filtrados.length} produto(s) exibido(s).`);
  }

  async function carregarLista(atualizarSelect = false) {
    statusMsg('statusListaMargens', 'Carregando...');
    const { itens } = await api('/api/cadastros/margens-lucro');
    itensCache = itens || [];
    todosProdutosCache = itensCache;
    if (atualizarSelect || el('mlProdutoSelect').options.length <= 1) {
      preencherSelectProdutos(todosProdutosCache);
      if (el('mlBuscaProdutoForm')?.value?.trim()) filtrarSelectProdutoForm(false);
    }
    aplicarFiltrosTabela();
  }

  el('mlBuscaProdutoForm')?.addEventListener('input', () => filtrarSelectProdutoForm(false));
  el('mlBuscaProdutoForm')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      filtrarSelectProdutoForm(true);
    }
  });

  el('mlProdutoSelect')?.addEventListener('change', (ev) => {
    selecionarProduto(ev.target.value).catch((e) => statusMsg('statusFormMargem', e.message, true));
  });

  el('mlMargemPercentual')?.addEventListener('input', calcularPrevia);
  el('mlPrecoBaseManual')?.addEventListener('input', calcularPrevia);

  el('mlFiltroBusca')?.addEventListener('input', aplicarFiltrosTabela);
  el('mlFiltroBusca')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      aplicarFiltrosTabela();
    }
  });
  el('mlFiltroMargem')?.addEventListener('change', aplicarFiltrosTabela);
  el('mlFiltroOrigem')?.addEventListener('change', aplicarFiltrosTabela);
  el('btnLimparFiltrosMargens')?.addEventListener('click', () => {
    if (el('mlFiltroBusca')) el('mlFiltroBusca').value = '';
    if (el('mlFiltroMargem')) el('mlFiltroMargem').value = 'TODAS';
    if (el('mlFiltroOrigem')) el('mlFiltroOrigem').value = 'TODAS';
    aplicarFiltrosTabela();
  });

  el('btnBuscarMargens')?.addEventListener('click', () => {
    carregarLista(false).catch((e) => statusMsg('statusListaMargens', e.message, true));
  });

  el('btnSalvarMargem')?.addEventListener('click', async () => {
    const produtoId = el('mlProdutoSelect').value;
    if (!produtoId) {
      statusMsg('statusFormMargem', 'Selecione um produto antes de salvar.', true);
      return;
    }
    const btn = el('btnSalvarMargem');
    btn.disabled = true;
    statusMsg('statusFormMargem', 'Salvando margem...');
    try {
      const { item } = await api(`/api/cadastros/margens-lucro/${encodeURIComponent(produtoId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          margemPercentual: el('mlMargemPercentual').value,
          precoBaseManual: el('mlPrecoBaseManual').value,
          dataVigencia: el('mlDataVigencia').value || null,
        }),
      });
      itemSelecionado = item;
      const boxProg = el('mlBoxProgramada');
      if (item.margemProgramadaPercentual !== null && item.dataVigenciaProgramada) {
        boxProg.hidden = false;
        el('mlProgramadaInfo').textContent = `${Number(item.margemProgramadaPercentual).toFixed(2)}% (${fmt(item.precoVendaProgramadoCentavos)}) em ${fmtDataBr(item.dataVigenciaProgramada)}`;
      } else {
        boxProg.hidden = true;
      }
      renderNotas(item);
      calcularPrevia();
      await carregarLista(false);
      await carregarHistorico();
      statusMsg(
        'statusFormMargem',
        item.dataVigenciaProgramada
          ? `Margem programada para ${fmtDataBr(item.dataVigenciaProgramada)}: ${Number(item.margemProgramadaPercentual).toFixed(2)}% (${fmt(item.precoVendaProgramadoCentavos)}).`
          : `Margem salva! Preço tabelado: ${fmt(item.precoVendaCentavos)}.`
      );
    } catch (e) {
      statusMsg('statusFormMargem', e.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  function abrirModalExclusaoHistorico(produtoId, reg) {
    exclusaoPendente = { produtoId, historicoId: reg.id };
    el('mlResumoExclusao').textContent = `Excluir registro de ${Number(reg.margem_percentual_nova).toFixed(2)}% (vigência ${fmtDataBr(reg.data_vigencia)})? Esta ação será registrada no log de usuários.`;
    el('mlSenhaExclusao').value = '';
    statusMsg('statusDlgExclusao', '');
    el('dlgConfirmarExclusaoHistorico').showModal();
    el('mlSenhaExclusao').focus();
  }

  el('btnCancelarExclusaoHistorico')?.addEventListener('click', () => {
    exclusaoPendente = null;
    el('dlgConfirmarExclusaoHistorico')?.close();
  });

  el('formExcluirHistoricoMargem')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!exclusaoPendente) return;
    const senha = el('mlSenhaExclusao').value;
    if (!senha) {
      statusMsg('statusDlgExclusao', 'Informe sua senha para continuar.', true);
      return;
    }
    const btn = el('btnConfirmarExclusaoHistorico');
    btn.disabled = true;
    statusMsg('statusDlgExclusao', 'Validando senha...');
    try {
      const { produtoId, historicoId } = exclusaoPendente;
      await api(`/api/cadastros/margens-lucro/${encodeURIComponent(produtoId)}/historico/${encodeURIComponent(historicoId)}`, {
        method: 'DELETE',
        body: JSON.stringify({ senha }),
      });
      exclusaoPendente = null;
      el('dlgConfirmarExclusaoHistorico').close();
      await selecionarProduto(produtoId);
      await carregarLista(false);
      await carregarHistorico();
      statusMsg('statusFormMargem', 'Registro removido do histórico e registrado no log de auditoria.');
    } catch (e) {
      statusMsg('statusDlgExclusao', e.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  el('btnFiltrarHistorico')?.addEventListener('click', () => {
    carregarHistorico().catch((e) => statusMsg('statusHistoricoMargens', e.message, true));
  });
  el('histFiltroProduto')?.addEventListener('change', () => {
    carregarHistorico().catch((e) => statusMsg('statusHistoricoMargens', e.message, true));
  });
  el('btnLimparFiltroHistorico')?.addEventListener('click', () => {
    if (el('histFiltroProduto')) el('histFiltroProduto').value = '';
    if (el('histFiltroBusca')) el('histFiltroBusca').value = '';
    carregarHistorico().catch((e) => statusMsg('statusHistoricoMargens', e.message, true));
  });

  el('tabBtnEdicao')?.addEventListener('click', () => ativarAba('edicao'));
  el('tabBtnTabela')?.addEventListener('click', () => ativarAba('tabela'));
  el('tabBtnHistorico')?.addEventListener('click', () => {
    ativarAba('historico');
    carregarHistorico().catch((e) => statusMsg('statusHistoricoMargens', e.message, true));
  });

  ativarAba('edicao');
  carregarLista(true).catch((e) => statusMsg('statusListaMargens', e.message, true));
  carregarHistorico().catch((e) => statusMsg('statusHistoricoMargens', e.message, true));
})();
