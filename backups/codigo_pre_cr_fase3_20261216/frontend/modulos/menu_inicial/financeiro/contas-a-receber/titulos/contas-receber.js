(function () {
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  const el = (id) => document.getElementById(id);
  const fmt = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const hoje = new Date().toISOString().slice(0, 10);

  if (!sessionStorage.getItem(CHAVE_SESSAO)) {
    window.location.replace('/login.html');
    return;
  }

  el('dataEmissao').value = hoje;
  el('primeiroVencimento').value = hoje;

  let contaAtual = null;

  function formatarDataBr(iso) {
    const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || '—');
  }

  function formatarDataHoraBr(iso) {
    if (!iso) return '—';
    const d = String(iso).slice(0, 10);
    const h = String(iso).slice(11, 19);
    return h ? `${formatarDataBr(d)} ${h}` : formatarDataBr(d);
  }

  function statusMsg(msg, erro = false) {
    const p = el('statusContasReceber');
    if (!p) return;
    p.textContent = msg || '';
    p.classList.toggle('status-erro', Boolean(erro));
  }

  function temPermissao(codigo) {
    const u = window.__usuarioAutenticado;
    if (!u) return false;
    if (String(u.perfil) === 'PROPRIETARIO' || String(u.perfil) === 'ADMIN') return true;
    return u.flags?.[codigo] === true || Number(u.flags?.[codigo]) === 1;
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

  function criarCelula(texto) {
    const td = document.createElement('td');
    td.textContent = texto ?? '—';
    return td;
  }

  function criarCelulaBadge(statusTexto) {
    const td = document.createElement('td');
    const sp = document.createElement('span');
    sp.className = `badge badge-${statusTexto || 'EM_ABERTO'}`;
    sp.textContent = statusTexto || '—';
    td.appendChild(sp);
    return td;
  }

  function preencherLinhaVazia(tbody, colunas, mensagem) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = colunas;
    td.textContent = mensagem;
    tr.appendChild(td);
    tbody.replaceChildren(tr);
  }

  async function carregarLista() {
    statusMsg('Carregando títulos...');
    const params = new URLSearchParams();
    const busca = el('filtroBusca').value.trim();
    const status = el('filtroStatus').value;
    const origem = el('filtroOrigem')?.value || '';
    const di = el('filtroDataInicial').value;
    const df = el('filtroDataFinal').value;
    if (busca) params.set('busca', busca);
    if (status && status !== 'TODOS') params.set('status', status);
    if (origem) params.set('origem', origem);
    if (di) params.set('dataInicial', di);
    if (df) params.set('dataFinal', df);

    const data = await api(`/api/financeiro/contas-receber?${params.toString()}`);
    el('indTotalTitulos').textContent = String(data.resumo?.totalTitulos || 0);
    el('indEmAberto').textContent = fmt(data.resumo?.emAbertoCentavos || 0);
    el('indVencido').textContent = fmt(data.resumo?.vencidoCentavos || 0);
    el('indRecebido').textContent = fmt(data.resumo?.recebidoCentavos || 0);

    const tbody = el('tbodyContasReceber');
    const contas = data.contas || [];
    if (!contas.length) {
      preencherLinhaVazia(tbody, 9, 'Nenhum título encontrado para os filtros informados.');
      statusMsg('');
      return;
    }

    const linhas = contas.map((c) => {
      const tr = document.createElement('tr');
      const tdAcao = document.createElement('td');
      const btnVer = document.createElement('button');
      btnVer.type = 'button';
      btnVer.className = 'sec btn-ver';
      btnVer.textContent = 'Detalhes';
      btnVer.addEventListener('click', () => {
        abrirDetalhes(c.id).catch((err) => statusMsg(err.message, true));
      });
      tdAcao.appendChild(btnVer);

      tr.append(
        criarCelula(c.numero),
        criarCelula(c.sacado),
        criarCelula(c.descricao),
        criarCelula(formatarDataBr(c.proximo_vencimento)),
        criarCelula(fmt(c.valor_reconhecido_centavos)),
        criarCelula(fmt(c.recebido_centavos)),
        criarCelula(fmt(c.saldo_centavos)),
        criarCelulaBadge(c.status_exibicao || c.status),
        tdAcao
      );
      return tr;
    });
    tbody.replaceChildren(...linhas);
    statusMsg('');
  }

  async function abrirDetalhes(id) {
    statusMsg('Carregando detalhes do título...');
    const { conta } = await api(`/api/financeiro/contas-receber/${encodeURIComponent(id)}`);
    contaAtual = conta;
    el('painelDetalheCR').hidden = false;
    el('detNumero').textContent = conta.numero || '';
    el('detResumo').textContent = `${conta.sacado || ''} — ${conta.descricao || ''} | Status: ${conta.status_exibicao || conta.status || ''}`;

    el('detOrigem').textContent = conta.origem || '—';
    el('detEmissao').textContent = formatarDataBr(conta.data_emissao);
    el('detValorOriginal').textContent = fmt(conta.valor_original_centavos);
    el('detSaldo').textContent = fmt(conta.saldo_centavos);
    el('detCentroCusto').textContent = conta.centro_custo_nome || '—';
    el('detGrupoCaixa').textContent = conta.grupo_caixa_nome || '—';
    el('detCondicao').textContent = conta.condicao_pagamento_nome || '—';
    el('detPedidoVenda').textContent = conta.pedido_venda_id ? `Vinculado (${String(conta.pedido_venda_id).slice(0, 8)})` : '—';
    el('detCobrancaPix').textContent = conta.pix_descricao || (conta.cobranca_pix_id ? String(conta.cobranca_pix_id).slice(0, 8) : '—');
    el('detNumeroDocumento').textContent = conta.numero_documento || '—';

    const tbP = el('tbodyParcelas');
    const parcelas = conta.parcelas || [];
    if (!parcelas.length) {
      preencherLinhaVazia(tbP, 7, 'Nenhuma parcela registrada.');
    } else {
      const podeReceberPerm = temPermissao('financeiro.contas_receber.receber');
      const linhasP = parcelas.map((p) => {
        const tr = document.createElement('tr');
        const podeBaixar = conta.status !== 'CANCELADO' && Number(p.saldo_centavos) > 0 && podeReceberPerm;
        const tdBaixa = document.createElement('td');
        if (podeBaixar) {
          const btnBaixar = document.createElement('button');
          btnBaixar.type = 'button';
          btnBaixar.className = 'btn-baixar';
          btnBaixar.textContent = 'Receber';
          btnBaixar.dataset.permissao = 'financeiro.contas_receber.receber';
          btnBaixar.addEventListener('click', () => {
            statusMsg(
              `Parcela ${p.numero}/${p.total_parcelas} selecionada. O modal de recebimento será habilitado na Fase 3 da modernização.`,
              false
            );
          });
          tdBaixa.appendChild(btnBaixar);
        } else {
          tdBaixa.textContent = '—';
        }

        tr.append(
          criarCelula(`${p.numero}/${p.total_parcelas}`),
          criarCelula(formatarDataBr(p.vencimento)),
          criarCelula(fmt(p.valor_original_centavos)),
          criarCelula(fmt(p.recebido_centavos)),
          criarCelula(fmt(p.saldo_centavos)),
          criarCelulaBadge(p.atrasada ? 'VENCIDO' : p.status),
          tdBaixa
        );
        return tr;
      });
      tbP.replaceChildren(...linhasP);
    }

    const tbR = el('tbodyRecebimentos');
    const recebimentos = conta.recebimentos || [];
    if (!recebimentos.length) {
      preencherLinhaVazia(tbR, 8, 'Nenhum recebimento ou estorno registrado.');
    } else {
      const estornadosIds = new Set(
        recebimentos.filter((r) => r.tipo === 'ESTORNO' && r.recebimento_original_id).map((r) => r.recebimento_original_id)
      );
      const podeEstornarPerm = temPermissao('financeiro.contas_receber.estornar');
      const linhasR = recebimentos.map((r) => {
        const tr = document.createElement('tr');
        const tdAcao = document.createElement('td');
        if (r.tipo === 'RECEBIMENTO' && !estornadosIds.has(r.id) && podeEstornarPerm) {
          const btnEst = document.createElement('button');
          btnEst.type = 'button';
          btnEst.className = 'sec btn-est';
          btnEst.textContent = 'Estornar';
          btnEst.dataset.permissao = 'financeiro.contas_receber.estornar';
          btnEst.addEventListener('click', () => {
            statusMsg('O modal de estorno com justificativa será habilitado na Fase 3 da modernização.', false);
          });
          tdAcao.appendChild(btnEst);
        } else {
          tdAcao.textContent = '—';
        }

        tr.append(
          criarCelula(formatarDataBr(r.data_recebimento)),
          criarCelula(r.tipo),
          criarCelula(String(r.parcela_numero ?? '')),
          criarCelula(r.banco_nome || '—'),
          criarCelula(r.forma_pagamento),
          criarCelula(fmt(r.valor_centavos)),
          criarCelula(r.usuario_nome),
          tdAcao
        );
        return tr;
      });
      tbR.replaceChildren(...linhasR);
    }

    const tbH = el('tbodyHistoricoCR');
    const historico = conta.historico || [];
    if (!historico.length) {
      preencherLinhaVazia(tbH, 4, 'Nenhum registro de auditoria encontrado.');
    } else {
      const linhasH = historico.map((h) => {
        const tr = document.createElement('tr');
        tr.append(
          criarCelula(formatarDataHoraBr(h.criado_em)),
          criarCelula(h.evento),
          criarCelula(h.usuario_nome || 'Sistema'),
          criarCelula(h.justificativa || '—')
        );
        return tr;
      });
      tbH.replaceChildren(...linhasH);
    }

    statusMsg('');
  }

  el('formNovoTitulo').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = el('msgNovoTitulo');
    msg.textContent = 'Salvando...';
    try {
      const res = await api('/api/financeiro/contas-receber', {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: crypto.randomUUID(),
          sacado: el('sacado').value,
          descricao: el('descricao').value,
          origem: el('origem').value,
          valorOriginal: el('valorOriginal').value,
          dataEmissao: el('dataEmissao').value,
          primeiroVencimento: el('primeiroVencimento').value,
          quantidadeParcelas: Number(el('quantidadeParcelas').value || 1),
          intervaloDias: Number(el('intervaloDias').value || 30),
          numeroDocumento: el('numeroDocumento').value,
        }),
      });
      msg.textContent = `Título ${res.conta.numero} lançado!`;
      ev.target.reset();
      el('dataEmissao').value = hoje;
      el('primeiroVencimento').value = hoje;
      await carregarLista();
    } catch (e) {
      msg.textContent = e.message;
    }
  });

  el('btnAtualizar').addEventListener('click', () => {
    carregarLista().catch((err) => statusMsg(err.message, true));
  });

  el('btnLimparFiltros')?.addEventListener('click', () => {
    el('filtroBusca').value = '';
    el('filtroStatus').value = 'TODOS';
    if (el('filtroOrigem')) el('filtroOrigem').value = '';
    el('filtroDataInicial').value = '';
    el('filtroDataFinal').value = '';
    carregarLista().catch((err) => statusMsg(err.message, true));
  });

  el('btnFecharDetalheCR')?.addEventListener('click', () => {
    contaAtual = null;
    el('painelDetalheCR').hidden = true;
  });

  el('btnExportarCsvCR')?.addEventListener('click', async () => {
    try {
      const token = sessionStorage.getItem(CHAVE_SESSAO) || '';
      if (!token) { window.location.replace('/login.html'); return; }
      const resp = await fetch('/api/financeiro/contas-receber/relatorios/exportar?tipo=EM_ABERTO', {
        headers: { 'x-session-token': token },
      });
      if (!resp.ok) {
        const d = await resp.json().catch(() => ({}));
        throw new Error(d.error || `Erro HTTP ${resp.status} ao exportar CSV.`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'relatorio-contas-receber-em_aberto.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      statusMsg(err.message, true);
    }
  });

  document.addEventListener('usuario-carregado', () => {
    if (contaAtual?.id) {
      abrirDetalhes(contaAtual.id).catch((err) => statusMsg(err.message, true));
    }
  });

  carregarLista().catch((err) => statusMsg(err.message, true));
})();
