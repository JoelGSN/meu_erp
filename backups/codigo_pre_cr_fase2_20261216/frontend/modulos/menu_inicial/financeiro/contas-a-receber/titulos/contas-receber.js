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

  let bancosCache = [];
  let contaAtual = null;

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

  function preencherLinhaVazia(tbody, colunas, mensagem) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = colunas;
    td.textContent = mensagem;
    tr.appendChild(td);
    tbody.replaceChildren(tr);
  }

  async function carregarBancos() {
    try {
      const r = await api('/api/cadastros/bancos');
      bancosCache = (r.bancos || []).filter((b) => b && b.ativa !== false && Number(b.ativa ?? 1) === 1);
    } catch {
      bancosCache = [];
    }
  }

  async function carregarLista() {
    const params = new URLSearchParams();
    const busca = el('filtroBusca').value.trim();
    const status = el('filtroStatus').value;
    const di = el('filtroDataInicial').value;
    const df = el('filtroDataFinal').value;
    if (busca) params.set('busca', busca);
    if (status && status !== 'TODOS') params.set('status', status);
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
      preencherLinhaVazia(tbody, 9, 'Nenhum título encontrado.');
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
        criarCelula(c.proximo_vencimento || '—'),
        criarCelula(fmt(c.valor_reconhecido_centavos)),
        criarCelula(fmt(c.recebido_centavos)),
        criarCelula(fmt(c.saldo_centavos)),
        criarCelula(c.status_exibicao || c.status),
        tdAcao
      );
      return tr;
    });
    tbody.replaceChildren(...linhas);
  }

  async function abrirDetalhes(id) {
    const { conta } = await api(`/api/financeiro/contas-receber/${encodeURIComponent(id)}`);
    contaAtual = conta;
    el('painelDetalheCR').hidden = false;
    el('detNumero').textContent = conta.numero || '';
    el('detResumo').textContent = `${conta.sacado || ''} — ${conta.descricao || ''} | Saldo: ${fmt(conta.saldo_centavos)}`;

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
          criarCelula(p.vencimento),
          criarCelula(fmt(p.valor_original_centavos)),
          criarCelula(fmt(p.recebido_centavos)),
          criarCelula(fmt(p.saldo_centavos)),
          criarCelula(p.status),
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
          criarCelula(r.data_recebimento),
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

  document.addEventListener('usuario-carregado', () => {
    if (contaAtual?.id) {
      abrirDetalhes(contaAtual.id).catch((err) => statusMsg(err.message, true));
    }
  });

  carregarBancos()
    .then(carregarLista)
    .catch((err) => statusMsg(err.message, true));
})();
