(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);
  const state = {
    usuario: null,
    pagina: 1,
    paginas: 1,
    histPagina: 1,
    histPaginas: 1,
    depositos: [],
    produtos: [],
    motivos: [],
    inventarioAtual: null,
  };

  const hojeIso = () => new Date().toISOString().slice(0, 10);
  const fmt = (v) => v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 6 });

  const temPermissao = (nome) => {
    const flags = state.usuario?.flags || {};
    return ['ADMIN', 'PROPRIETARIO'].includes(String(state.usuario?.perfil || '')) ||
      flags[nome] === true || Number(flags[nome]) === 1;
  };

  const podeOperar = (permEspecifica) => temPermissao(permEspecifica) || temPermissao('estoque.movimentacao.registrar');

  function mostrar(id, mensagem, erro) {
    const el = $(id);
    if (!el) return;
    el.textContent = mensagem || '';
    el.classList.toggle('erro', Boolean(erro));
  }

  async function api(url, options) {
    const headers = { 'Content-Type': 'application/json', ...(options?.headers || {}) };
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    if (token) headers['x-session-token'] = token;
    const response = await fetch(url, { ...(options || {}), headers });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Não foi possível concluir a operação.');
    return data;
  }

  function ativarAba(nome) {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('ativo', b.dataset.tab === nome));
    document.querySelectorAll('.tab-painel').forEach((p) => { p.hidden = p.id !== `tab-${nome}`; });
  }

  function preencherSelectDepositos() {
    const selects = [
      ['filtroDeposito', 2],
      ['entDeposito', 1],
      ['saiDeposito', 1],
      ['trfOrigem', 1],
      ['trfDestino', 1],
      ['ajuDeposito', 1],
      ['invDeposito', 1],
      ['histDeposito', 2],
    ];
    selects.forEach(([id, fixas]) => {
      const sel = $(id);
      if (!sel) return;
      const atual = sel.value;
      while (sel.options.length > fixas) sel.remove(fixas);
      state.depositos.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d.id;
        opt.textContent = `${d.codigo} — ${d.nome}`;
        sel.append(opt);
      });
      if ([...sel.options].some((o) => o.value === atual)) sel.value = atual;
    });
  }

  function preencherSelectProdutos() {
    const selects = [
      ['entProduto', 1],
      ['saiProduto', 1],
      ['trfProduto', 1],
      ['ajuProduto', 1],
      ['histProduto', 1],
    ];
    selects.forEach(([id, fixas]) => {
      const sel = $(id);
      if (!sel) return;
      const atual = sel.value;
      while (sel.options.length > fixas) sel.remove(fixas);
      state.produtos.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `${p.codigo} — ${p.nome} (${p.unidadeMedida})`;
        sel.append(opt);
      });
      if ([...sel.options].some((o) => o.value === atual)) sel.value = atual;
    });
  }

  function preencherSelectMotivos() {
    const mapa = [
      ['entMotivo', 'ENTRADA', true],
      ['saiMotivo', 'SAIDA', true],
      ['ajuMotivo', 'AJUSTE', true],
      ['invMotivoConclusao', 'AJUSTE', false],
    ];
    mapa.forEach(([id, tipo, temSelecione]) => {
      const sel = $(id);
      if (!sel) return;
      while (sel.options.length > (temSelecione ? 1 : 0)) sel.remove(temSelecione ? 1 : 0);
      state.motivos.filter((m) => m.tipo === tipo).forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.descricao;
        sel.append(opt);
      });
    });
  }

  async function carregarAuxiliares() {
    const [depResp, prodResp, motResp] = await Promise.all([
      api('/api/estoque/depositos?ativos=1'),
      api('/api/cadastros/produtos?status=ATIVO&limite=200').catch(() => ({ produtos: [] })),
      api('/api/cadastros/motivos-estoque?ativos=1').catch(() => ({ motivos: [] })),
    ]);
    state.depositos = depResp.depositos || [];
    state.produtos = prodResp.produtos || [];
    state.motivos = motResp.motivos || [];
    preencherSelectDepositos();
    preencherSelectProdutos();
    preencherSelectMotivos();
  }

  async function carregarIndicadores() {
    if (!temPermissao('estoque.posicao.visualizar') && !temPermissao('estoque.movimentacao.registrar')) return;
    const data = await api('/api/estoque/indicadores');
    const ind = data.indicadores || {};
    $('indAtivos').textContent = fmt(ind.produtosAtivos);
    $('indSemSaldo').textContent = fmt(ind.semSaldo);
    $('indAbaixoMinimo').textContent = fmt(ind.abaixoMinimo);
    $('indPontoReposicao').textContent = fmt(ind.pontoReposicao);
    $('indAcimaMaximo').textContent = fmt(ind.acimaMaximo);
    $('indSemDeposito').textContent = fmt(ind.comSemDeposito);
    $('indRecentes').textContent = fmt(ind.movimentacoesRecentes7d);
    $('cardSemSaldo').classList.toggle('perigo', Number(ind.semSaldo) > 0);
    $('cardAbaixoMinimo').classList.toggle('perigo', Number(ind.abaixoMinimo) > 0);
    $('cardPontoReposicao').classList.toggle('alerta', Number(ind.pontoReposicao) > 0);
    $('cardAcimaMaximo').classList.toggle('alerta', Number(ind.acimaMaximo) > 0);
    $('cardSemDeposito').classList.toggle('alerta', Number(ind.comSemDeposito) > 0);
  }

  const SITUACAO_LABELS = {
    NORMAL: 'Normal',
    ABAIXO_MINIMO: 'Abaixo do mínimo',
    PONTO_REPOSICAO: 'Ponto de reposição',
    ACIMA_MAXIMO: 'Acima do máximo',
    SEM_SALDO: 'Sem saldo',
  };

  async function carregarPosicao() {
    const params = new URLSearchParams({
      q: $('filtroBusca').value.trim(),
      marca: $('filtroMarca').value.trim(),
      modelo: $('filtroModelo').value.trim(),
      depositoId: $('filtroDeposito').value,
      situacao: $('filtroSituacao').value,
      saldoFiltro: $('filtroSaldo').value,
      status: $('filtroStatus').value,
      pagina: String(state.pagina),
      limite: '100',
    });
    mostrar('statusPosicao', 'Atualizando posição...');
    const data = await api(`/api/estoque/posicao?${params}`);
    const tbody = $('tbodyPosicao');
    const produtos = data.produtos || [];
    if (!produtos.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 10;
      td.className = 'muted';
      td.textContent = 'Nenhum produto encontrado para os filtros informados.';
      tr.appendChild(td);
      tbody.replaceChildren(tr);
    } else {
      tbody.replaceChildren(...produtos.map((p) => {
        const tr = document.createElement('tr');
        const minMax = (p.estoqueMinimo !== null || p.estoqueMaximo !== null)
          ? `${p.estoqueMinimo !== null ? fmt(p.estoqueMinimo) : '—'} / ${p.estoqueMaximo !== null ? fmt(p.estoqueMaximo) : '—'}`
          : '—';
        [p.codigo, p.nome, p.marca || '—', p.modelo || '—', p.unidadeMedida, fmt(p.estoque), fmt(p.estoqueTotal), minMax].forEach((val) => {
          const td = document.createElement('td');
          td.textContent = val;
          tr.appendChild(td);
        });
        const tdSit = document.createElement('td');
        const spSit = document.createElement('span');
        spSit.className = 'badge-sit';
        if (p.situacaoEstoque) spSit.classList.add(String(p.situacaoEstoque).replace(/[^A-Za-z0-9_-]/g, ''));
        spSit.textContent = SITUACAO_LABELS[p.situacaoEstoque] || p.situacaoEstoque;
        tdSit.appendChild(spSit);
        tr.appendChild(tdSit);

        const tdAc = document.createElement('td');
        const box = document.createElement('div');
        box.className = 'acoes-linha';
        const ativo = p.status === 'ATIVO';
        const mapa = { entradas: 'estoque.entrada.registrar', saidas: 'estoque.saida.registrar', transferencias: 'estoque.transferencia.registrar', ajustes: 'estoque.ajuste.registrar' };
        [['entradas', 'Entrada'], ['saidas', 'Saída'], ['transferencias', 'Transferir'], ['ajustes', 'Ajuste']].forEach(([rapida, txt]) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sec';
          btn.dataset.rapida = rapida;
          btn.dataset.id = p.id;
          btn.textContent = txt;
          btn.hidden = !ativo || !podeOperar(mapa[rapida]);
          box.appendChild(btn);
        });
        tdAc.appendChild(box);
        tr.appendChild(tdAc);
        return tr;
      }));
    }
    state.paginas = data.paginacao?.paginas || 1;
    $('textoPagina').textContent = `Página ${state.pagina} de ${state.paginas}`;
    $('btnAnterior').disabled = state.pagina <= 1;
    $('btnProxima').disabled = state.pagina >= state.paginas;
    mostrar('statusPosicao', `${data.paginacao?.total || 0} produto(s) encontrados.`);
  }

  async function consultarSaldoLocal(produtoId, depositoId) {
    if (!produtoId) return null;
    const depParam = depositoId === '' || depositoId === null ? 'SEM_DEPOSITO' : depositoId;
    const prod = state.produtos.find((p) => p.id === produtoId);
    if (!prod) return null;
    const data = await api(`/api/estoque/posicao?q=${encodeURIComponent(prod.codigo)}&depositoId=${encodeURIComponent(depParam)}&status=TODOS&limite=50`);
    const item = (data.produtos || []).find((x) => x.id === produtoId);
    if (item) return { saldo: item.estoque, unidade: item.unidadeMedida };
    return { saldo: 0, unidade: prod.unidadeMedida };
  }

  async function atualizarInfoSaldo(produtoSelectId, depositoSelectId, infoId) {
    const prodId = $(produtoSelectId).value;
    const depVal = $(depositoSelectId).value;
    if (!prodId) { $(infoId).textContent = ''; return null; }
    try {
      const res = await consultarSaldoLocal(prodId, depVal === 'SEM_DEPOSITO' ? '' : depVal);
      if (res) {
        $(infoId).textContent = `Saldo disponível no local selecionado: ${fmt(res.saldo)} ${res.unidade}`;
        return res;
      }
    } catch (_) {}
    return null;
  }

  async function atualizarResumoAjuste() {
    const prodId = $('ajuProduto').value;
    const depId = $('ajuDeposito').value;
    if (!prodId) {
      $('ajuSaldoAtual').textContent = '—';
      $('ajuDiferenca').textContent = '—';
      return;
    }
    try {
      const res = await consultarSaldoLocal(prodId, depId);
      const saldoAtual = Number(res?.saldo || 0);
      const unidade = res?.unidade || '';
      $('ajuSaldoAtual').textContent = `${fmt(saldoAtual)} ${unidade}`;
      const desejadoStr = $('ajuSaldoDesejado').value;
      if (desejadoStr === '') {
        $('ajuDiferenca').textContent = '—';
        return;
      }
      const desejado = Number(desejadoStr);
      const dif = desejado - saldoAtual;
      if (Math.abs(dif) < 1e-9) {
        $('ajuDiferenca').textContent = '0 (sem alteração)';
      } else if (dif > 0) {
        $('ajuDiferenca').textContent = `+${fmt(dif)} ${unidade} (Entrada)`;
      } else {
        $('ajuDiferenca').textContent = `${fmt(dif)} ${unidade} (Saída)`;
      }
    } catch (_) {}
  }

  async function registrarEntrada(ev) {
    ev.preventDefault();
    const btn = $('formEntrada').querySelector('button[type="submit"]');
    btn.disabled = true;
    mostrar('statusEntrada', 'Registrando entrada...');
    try {
      await api('/api/estoque/movimentacoes', {
        method: 'POST',
        body: JSON.stringify({
          produtoId: $('entProduto').value,
          tipo: 'ENTRADA',
          depositoId: $('entDeposito').value || null,
          quantidade: $('entQuantidade').value,
          dataMovimentacao: $('entData').value || null,
          motivoId: $('entMotivo').value,
          referencia: $('entReferencia').value.trim(),
          observacoes: $('entObservacoes').value.trim(),
          origem: 'MANUAL',
          operacaoId: crypto.randomUUID(),
        }),
      });
      $('formEntrada').reset();
      $('entData').value = hojeIso();
      mostrar('statusEntrada', 'Entrada registrada com sucesso.');
      await Promise.all([carregarPosicao(), carregarIndicadores()]);
    } catch (e) {
      mostrar('statusEntrada', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function registrarSaida(ev) {
    ev.preventDefault();
    const btn = $('formSaida').querySelector('button[type="submit"]');
    btn.disabled = true;
    mostrar('statusSaida', 'Registrando saída...');
    try {
      await api('/api/estoque/movimentacoes', {
        method: 'POST',
        body: JSON.stringify({
          produtoId: $('saiProduto').value,
          tipo: 'SAIDA',
          depositoId: $('saiDeposito').value || null,
          quantidade: $('saiQuantidade').value,
          dataMovimentacao: $('saiData').value || null,
          motivoId: $('saiMotivo').value,
          referencia: $('saiReferencia').value.trim(),
          observacoes: $('saiObservacoes').value.trim(),
          origem: 'MANUAL',
          operacaoId: crypto.randomUUID(),
        }),
      });
      $('formSaida').reset();
      $('saiData').value = hojeIso();
      $('saldoSaidaInfo').textContent = '';
      mostrar('statusSaida', 'Saída registrada com sucesso.');
      await Promise.all([carregarPosicao(), carregarIndicadores()]);
    } catch (e) {
      mostrar('statusSaida', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function registrarTransferencia(ev) {
    ev.preventDefault();
    const btn = $('formTransferencia').querySelector('button[type="submit"]');
    btn.disabled = true;
    mostrar('statusTransferencia', 'Registrando transferência...');
    try {
      await api('/api/estoque/transferencias', {
        method: 'POST',
        body: JSON.stringify({
          produtoId: $('trfProduto').value,
          depositoOrigemId: $('trfOrigem').value === 'SEM_DEPOSITO' ? null : $('trfOrigem').value,
          depositoDestinoId: $('trfDestino').value,
          quantidade: $('trfQuantidade').value,
          dataMovimentacao: $('trfData').value || null,
          motivo: $('trfMotivo').value.trim(),
          referencia: $('trfReferencia').value.trim(),
          observacoes: $('trfObservacoes').value.trim(),
          operacaoId: crypto.randomUUID(),
        }),
      });
      $('formTransferencia').reset();
      $('trfData').value = hojeIso();
      $('trfMotivo').value = 'Transferência entre depósitos';
      $('saldoTrfInfo').textContent = '';
      mostrar('statusTransferencia', 'Transferência registrada com sucesso.');
      await Promise.all([carregarPosicao(), carregarIndicadores()]);
    } catch (e) {
      mostrar('statusTransferencia', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function registrarAjuste(ev) {
    ev.preventDefault();
    const difTexto = $('ajuDiferenca').textContent;
    if (!window.confirm(`Confirmar ajuste de estoque?\nSaldo atual: ${$('ajuSaldoAtual').textContent}\nDiferença: ${difTexto}`)) return;
    const btn = $('formAjuste').querySelector('button[type="submit"]');
    btn.disabled = true;
    mostrar('statusAjuste', 'Registrando ajuste...');
    try {
      await api('/api/estoque/movimentacoes', {
        method: 'POST',
        body: JSON.stringify({
          produtoId: $('ajuProduto').value,
          tipo: 'AJUSTE',
          depositoId: $('ajuDeposito').value || null,
          saldoDesejado: $('ajuSaldoDesejado').value,
          motivoId: $('ajuMotivo').value,
          observacoes: $('ajuObservacoes').value.trim(),
          origem: 'MANUAL',
          operacaoId: crypto.randomUUID(),
        }),
      });
      $('formAjuste').reset();
      $('ajuSaldoAtual').textContent = '—';
      $('ajuDiferenca').textContent = '—';
      mostrar('statusAjuste', 'Ajuste registrado com sucesso.');
      await Promise.all([carregarPosicao(), carregarIndicadores()]);
    } catch (e) {
      mostrar('statusAjuste', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function carregarInventarios() {
    if (!temPermissao('estoque.inventario.gerenciar')) return;
    const data = await api('/api/estoque/inventarios');
    const lista = data.inventarios || [];
    const tbody = $('tbodyInventarios');
    if (!lista.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="muted">Nenhum inventário cadastrado.</td></tr>';
      return;
    }
    tbody.replaceChildren(...lista.map((inv) => {
      const tr = document.createElement('tr');
      for (let i = 0; i < 7; i += 1) tr.appendChild(document.createElement('td'));
      const tdBtn = document.createElement('td');
      const btnAbrir = document.createElement('button');
      btnAbrir.type = 'button';
      btnAbrir.className = 'sec';
      btnAbrir.dataset.invAbrir = '';
      btnAbrir.textContent = 'Abrir';
      tdBtn.appendChild(btnAbrir);
      tr.appendChild(tdBtn);
      tr.children[0].textContent = inv.codigo;
      tr.children[1].textContent = inv.depositoNome;
      tr.children[2].textContent = inv.status;
      tr.children[3].textContent = inv.contagemCega ? 'Sim' : 'Não';
      tr.children[4].textContent = `${inv.itensContados}/${inv.totalItens}`;
      tr.children[5].textContent = new Date(inv.criadoEm).toLocaleString('pt-BR');
      tr.children[6].textContent = inv.usuarioAbertura || '—';
      tr.querySelector('[data-inv-abrir]').dataset.id = inv.id;
      return tr;
    }));
  }

  function renderItensInventario() {
    const inv = state.inventarioAtual;
    if (!inv) return;
    const busca = $('invBuscaItem').value.trim().toLowerCase();
    const itens = (inv.itens || []).filter((it) => {
      if (!busca) return true;
      return it.produtoNome.toLowerCase().includes(busca) ||
        it.produtoCodigo.toLowerCase().includes(busca) ||
        String(it.codigoBarras || '').toLowerCase().includes(busca);
    });
    const aberto = inv.status === 'ABERTO';
    $('tbodyInvItens').replaceChildren(...itens.map((it) => {
      const tr = document.createElement('tr');
      [
        `${it.produtoCodigo} — ${it.produtoNome}`,
        it.unidadeMedida,
        it.saldoSistema === null ? 'Cega' : fmt(it.saldoSistema),
        it.movimentadoDurante === null ? 'Cega' : fmt(it.movimentadoDurante),
      ].forEach((val) => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      });
      const tdCont = document.createElement('td');
      const inpContada = document.createElement('input');
      inpContada.type = 'number';
      inpContada.min = '0';
      inpContada.step = '0.000001';
      inpContada.className = 'input-contagem';
      inpContada.dataset.contada = '';
      inpContada.dataset.itemId = it.id;
      inpContada.value = it.quantidadeContada === null ? '' : it.quantidadeContada;
      inpContada.disabled = !aberto;
      tdCont.appendChild(inpContada);

      const tdDif = document.createElement('td');
      tdDif.textContent = it.diferenca === null ? (inv.contagemCega && aberto ? 'Cega' : '—') : fmt(it.diferenca);

      const tdObs = document.createElement('td');
      const inpObs = document.createElement('input');
      inpObs.type = 'text';
      inpObs.maxLength = 500;
      inpObs.className = 'input-contagem';
      inpObs.style.width = '160px';
      inpObs.dataset.obs = '';
      inpObs.dataset.itemId = it.id;
      inpObs.value = it.observacao || '';
      inpObs.disabled = !aberto;
      tdObs.appendChild(inpObs);

      tr.append(tdCont, tdDif, tdObs);
      return tr;
    }));
  }

  async function abrirDetalheInventario(id) {
    const data = await api(`/api/estoque/inventarios/${encodeURIComponent(id)}`);
    state.inventarioAtual = data.inventario;
    const inv = state.inventarioAtual;
    $('tituloInvDetalhe').textContent = `Inventário ${inv.codigo} — ${inv.depositoNome} (${inv.status})`;
    $('subInvDetalhe').textContent = `Aberto em ${new Date(inv.criadoEm).toLocaleString('pt-BR')} por ${inv.usuarioAbertura || '—'}${inv.contagemCega ? ' · Contagem cega' : ''}`;
    $('acoesInvAberto').hidden = inv.status !== 'ABERTO';
    $('painelDetalheInventario').hidden = false;
    renderItensInventario();
    mostrar('statusInvDetalhe', '');
  }

  async function criarInventario(ev) {
    ev.preventDefault();
    mostrar('statusInventario', 'Abrindo inventário...');
    try {
      const data = await api('/api/estoque/inventarios', {
        method: 'POST',
        body: JSON.stringify({
          depositoId: $('invDeposito').value,
          contagemCega: $('invContagemCega').checked,
          observacoes: $('invObservacoes').value.trim(),
        }),
      });
      $('formAbrirInventario').reset();
      mostrar('statusInventario', `Inventário ${data.inventario.codigo} aberto.`);
      await carregarInventarios();
      await abrirDetalheInventario(data.inventario.id);
    } catch (e) {
      mostrar('statusInventario', e.message, true);
    }
  }

  async function salvarContagem() {
    const inv = state.inventarioAtual;
    if (!inv) return;
    const itens = [...$('tbodyInvItens').querySelectorAll('[data-contada]')].map((inp) => {
      const obs = $('tbodyInvItens').querySelector(`[data-obs][data-item-id="${inp.dataset.itemId}"]`);
      return { itemId: inp.dataset.itemId, quantidadeContada: inp.value, observacao: obs?.value || '' };
    });
    mostrar('statusInvDetalhe', 'Salvando contagem...');
    try {
      const data = await api(`/api/estoque/inventarios/${encodeURIComponent(inv.id)}/contagem`, {
        method: 'PUT',
        body: JSON.stringify({ itens }),
      });
      state.inventarioAtual = data.inventario;
      renderItensInventario();
      await carregarInventarios();
      mostrar('statusInvDetalhe', 'Contagem salva com sucesso.');
    } catch (e) {
      mostrar('statusInvDetalhe', e.message, true);
    }
  }

  async function concluirInv() {
    const inv = state.inventarioAtual;
    if (!inv) return;
    if (!window.confirm(`Concluir inventário ${inv.codigo}? Os ajustes das divergências serão efetivados no estoque.`)) return;
    mostrar('statusInvDetalhe', 'Concluindo inventário e aplicando ajustes...');
    try {
      const res = await api(`/api/estoque/inventarios/${encodeURIComponent(inv.id)}/concluir`, {
        method: 'POST',
        body: JSON.stringify({
          motivoId: $('invMotivoConclusao').value || null,
          operacaoId: crypto.randomUUID(),
        }),
      });
      state.inventarioAtual = res.inventario;
      await abrirDetalheInventario(inv.id);
      await Promise.all([carregarInventarios(), carregarPosicao(), carregarIndicadores()]);
      mostrar('statusInvDetalhe', `Inventário concluído. ${res.ajustesGerados} ajuste(s) gerado(s).`);
    } catch (e) {
      mostrar('statusInvDetalhe', e.message, true);
    }
  }

  async function cancelarInv() {
    const inv = state.inventarioAtual;
    if (!inv || !window.confirm(`Cancelar inventário ${inv.codigo}? Nenhuma movimentação será gerada.`)) return;
    try {
      await api(`/api/estoque/inventarios/${encodeURIComponent(inv.id)}/cancelar`, { method: 'POST', body: '{}' });
      await abrirDetalheInventario(inv.id);
      await carregarInventarios();
      mostrar('statusInvDetalhe', 'Inventário cancelado.');
    } catch (e) {
      mostrar('statusInvDetalhe', e.message, true);
    }
  }

  async function carregarHistorico() {
    if (!temPermissao('estoque.movimentacao.consultar')) return;
    const params = new URLSearchParams({
      pagina: String(state.histPagina),
      limite: '100',
      dataInicial: $('histDataIni').value,
      dataFinal: $('histDataFim').value,
      produtoId: $('histProduto').value,
      tipo: $('histTipo').value,
      depositoId: $('histDeposito').value,
      motivo: $('histMotivo').value.trim(),
    });
    mostrar('statusHistorico', 'Carregando movimentações...');
    const data = await api(`/api/estoque/movimentacoes?${params}`);
    const rows = data.movimentacoes || [];
    const tbody = $('tbodyHistorico');
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="muted">Nenhuma movimentação encontrada para os filtros.</td></tr>';
    } else {
      tbody.replaceChildren(...rows.map((m) => {
        const tr = document.createElement('tr');
        for (let i = 0; i < 10; i += 1) tr.appendChild(document.createElement('td'));
        tr.children[0].textContent = new Date(m.criadoEm).toLocaleString('pt-BR');
        tr.children[1].textContent = `${m.codigoProduto} — ${m.produto}`;
        tr.children[2].textContent = m.tipo.replaceAll('_', ' ');
        tr.children[3].textContent = m.origem || 'MANUAL';
        tr.children[4].textContent = `${m.efeito < 0 ? '-' : m.efeito > 0 ? '+' : ''}${fmt(m.quantidade)} ${m.unidadeMedida}`;
        tr.children[5].textContent = m.saldoResultante === null ? '—' : `${fmt(m.saldoResultante)} ${m.unidadeMedida}`;
        tr.children[6].textContent = m.tipo === 'TRANSFERENCIA' ? `${m.depositoOrigem} → ${m.depositoDestino}` : (m.deposito || 'Sem depósito');
        tr.children[7].textContent = m.motivo;
        tr.children[8].textContent = m.referencia || '—';
        tr.children[9].textContent = m.usuario || '—';
        return tr;
      }));
    }
    state.histPaginas = data.paginacao?.paginas || 1;
    $('textoHistPagina').textContent = `Página ${state.histPagina} de ${state.histPaginas}`;
    $('btnHistAnterior').disabled = state.histPagina <= 1;
    $('btnHistProxima').disabled = state.histPagina >= state.histPaginas;
    mostrar('statusHistorico', `${data.paginacao?.total || 0} movimentação(ões) encontradas.`);
  }

  async function iniciar() {
    try {
      const data = await api('/api/auth/me');
      state.usuario = data.usuario;
      if (!state.usuario) throw new Error('Sessão inválida. Entre novamente.');
      $('entData').value = hojeIso();
      $('saiData').value = hojeIso();
      $('trfData').value = hojeIso();
      await carregarAuxiliares();
      await Promise.allSettled([carregarIndicadores(), carregarPosicao(), carregarHistorico(), carregarInventarios()]);
    } catch (error) {
      mostrar('statusPosicao', error.message, true);
      if (/sessão/i.test(error.message)) window.location.replace('/login.html');
    }
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ativarAba(btn.dataset.tab);
      if (btn.dataset.tab === 'historico') carregarHistorico().catch((e) => mostrar('statusHistorico', e.message, true));
      if (btn.dataset.tab === 'inventario') carregarInventarios().catch((e) => mostrar('statusInventario', e.message, true));
    });
  });

  $('btnFiltrar').addEventListener('click', () => { state.pagina = 1; carregarPosicao().catch((e) => mostrar('statusPosicao', e.message, true)); });
  ['filtroBusca', 'filtroMarca', 'filtroModelo'].forEach((id) => $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('btnFiltrar').click(); } }));
  ['filtroDeposito', 'filtroSituacao', 'filtroSaldo', 'filtroStatus'].forEach((id) => $(id).addEventListener('change', () => $('btnFiltrar').click()));
  $('cardAbaixoMinimo')?.addEventListener('click', () => {
    $('filtroSituacao').value = 'ABAIXO_MINIMO';
    $('btnFiltrar').click();
  });
  $('btnAnterior').addEventListener('click', () => { if (state.pagina > 1) { state.pagina -= 1; carregarPosicao(); } });
  $('btnProxima').addEventListener('click', () => { if (state.pagina < state.paginas) { state.pagina += 1; carregarPosicao(); } });

  $('tbodyPosicao').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-rapida]');
    if (!btn) return;
    const prodId = btn.dataset.id;
    const depFiltro = $('filtroDeposito').value;
    const destinoTab = btn.dataset.rapida;
    ativarAba(destinoTab);
    if (destinoTab === 'entradas') { $('entProduto').value = prodId; if (depFiltro && depFiltro !== 'SEM_DEPOSITO') $('entDeposito').value = depFiltro; }
    if (destinoTab === 'saidas') { $('saiProduto').value = prodId; if (depFiltro && depFiltro !== 'SEM_DEPOSITO') $('saiDeposito').value = depFiltro; atualizarInfoSaldo('saiProduto', 'saiDeposito', 'saldoSaidaInfo'); }
    if (destinoTab === 'transferencias') { $('trfProduto').value = prodId; $('trfOrigem').value = depFiltro || 'SEM_DEPOSITO'; atualizarInfoSaldo('trfProduto', 'trfOrigem', 'saldoTrfInfo'); }
    if (destinoTab === 'ajustes') { $('ajuProduto').value = prodId; if (depFiltro && depFiltro !== 'SEM_DEPOSITO') $('ajuDeposito').value = depFiltro; atualizarResumoAjuste(); }
  });

  $('saiProduto').addEventListener('change', () => atualizarInfoSaldo('saiProduto', 'saiDeposito', 'saldoSaidaInfo'));
  $('saiDeposito').addEventListener('change', () => atualizarInfoSaldo('saiProduto', 'saiDeposito', 'saldoSaidaInfo'));
  $('trfProduto').addEventListener('change', () => atualizarInfoSaldo('trfProduto', 'trfOrigem', 'saldoTrfInfo'));
  $('trfOrigem').addEventListener('change', () => atualizarInfoSaldo('trfProduto', 'trfOrigem', 'saldoTrfInfo'));
  $('ajuProduto').addEventListener('change', atualizarResumoAjuste);
  $('ajuDeposito').addEventListener('change', atualizarResumoAjuste);
  $('ajuSaldoDesejado').addEventListener('input', atualizarResumoAjuste);

  $('formEntrada').addEventListener('submit', registrarEntrada);
  $('formSaida').addEventListener('submit', registrarSaida);
  $('formTransferencia').addEventListener('submit', registrarTransferencia);
  $('formAjuste').addEventListener('submit', registrarAjuste);

  $('formAbrirInventario').addEventListener('submit', criarInventario);
  $('tbodyInventarios').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inv-abrir]');
    if (btn) abrirDetalheInventario(btn.dataset.id).catch((err) => mostrar('statusInventario', err.message, true));
  });
  $('invBuscaItem').addEventListener('input', renderItensInventario);
  $('btnFecharInv').addEventListener('click', () => { $('painelDetalheInventario').hidden = true; state.inventarioAtual = null; });
  $('btnSalvarContagem').addEventListener('click', salvarContagem);
  $('btnConcluirInv').addEventListener('click', concluirInv);
  $('btnCancelarInv').addEventListener('click', cancelarInv);

  $('btnFiltrarHistorico').addEventListener('click', () => { state.histPagina = 1; carregarHistorico().catch((e) => mostrar('statusHistorico', e.message, true)); });
  $('btnHistAnterior').addEventListener('click', () => { if (state.histPagina > 1) { state.histPagina -= 1; carregarHistorico(); } });
  $('btnHistProxima').addEventListener('click', () => { if (state.histPagina < state.histPaginas) { state.histPagina += 1; carregarHistorico(); } });

  document.addEventListener('DOMContentLoaded', iniciar);
})();
