(function () {
  const el = (id) => document.getElementById(id);

  function getSessaoToken() {
    try { return sessionStorage.getItem('api_banco_sessao_token') || ''; } catch { return ''; }
  }

  async function api(path, options = {}) {
    const token = getSessaoToken();
    if (!token) {
      window.location.replace('/login.html');
      throw new Error('Sessão expirada.');
    }
    const headers = { 'Content-Type': 'application/json', 'x-session-token': token, ...(options.headers || {}) };
    const resp = await fetch(path, { ...options, headers });
    if (resp.status === 401) {
      try { sessionStorage.removeItem('api_banco_sessao_token'); } catch { }
      window.location.replace('/login.html');
      throw new Error('Sessão expirada.');
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.mensagem || data.error || `Erro HTTP ${resp.status}`);
    return data;
  }

  function moeda(centavos) {
    return (Number(centavos || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function moedaReais(reais) {
    return Number(reais || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function dataBr(iso) {
    const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || '—');
  }

  function setStatus(id, msg, erro = false) {
    const s = el(id);
    if (!s) return;
    s.textContent = msg || '';
    s.classList.toggle('status-erro', Boolean(erro));
  }

  function ativarAba(aba) {
    const mapa = {
      resumo: { sec: el('painelRelResumo'), btn: el('tabBtnRelResumo') },
      cr: { sec: el('painelRelCR'), btn: el('tabBtnRelCR') },
      cp: { sec: el('painelRelCP'), btn: el('tabBtnRelCP') },
    };
    for (const [k, obj] of Object.entries(mapa)) {
      const ativo = k === aba;
      if (obj.sec) obj.sec.hidden = !ativo;
      if (obj.btn) obj.btn.classList.toggle('sec', !ativo);
    }
  }

  let ultimasContasResumo = [];

  async function carregarResumo() {
    setStatus('statusResFin', 'Carregando posição financeira...');
    const params = new URLSearchParams();
    if (el('resFinDataIni')?.value) params.set('dataInicial', el('resFinDataIni').value);
    if (el('resFinDataFim')?.value) params.set('dataFinal', el('resFinDataFim').value);
    const [fc, bancosRes] = await Promise.all([
      api(`/api/financeiro/fluxo-caixa?${params.toString()}`),
      api('/api/financeiro/bancos/saldos').catch(() => ({ contas: [] })),
    ]);
    const res = fc.resumo || {};
    const contas = bancosRes.contas || [];
    ultimasContasResumo = contas;
    const totalBancos = contas.reduce((s, b) => s + Number(b.saldoAtualCentavos || 0), 0);

    el('resFinBancos').textContent = moeda(totalBancos);
    el('resFinEntradas').textContent = moeda(res.entradasRealizadasCentavos || 0);
    el('resFinSaidas').textContent = moeda(res.saidasRealizadasCentavos || 0);
    el('resFinRecPrev').textContent = moeda(res.recebimentosPrevistosCentavos || 0);
    el('resFinPagPrev').textContent = moeda(res.pagamentosPrevistosCentavos || 0);
    el('resFinProj').textContent = moeda(res.saldoProjetadoFinalCentavos || 0);

    const tb = el('tbodyResFinBancos');
    tb.replaceChildren();
    if (!contas.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.textContent = 'Nenhuma conta bancária encontrada.';
      tr.appendChild(td);
      tb.appendChild(tr);
    } else {
      for (const b of contas) {
        const tr = document.createElement('tr');
        [
          b.nome || b.nomeBanco || '—',
          b.nomeBanco || b.bancoNome || b.codigo || '—',
          moeda(b.saldoInicialCentavos || 0),
          moeda(b.totalEntradasCentavos ?? b.entradasCentavos ?? 0),
          moeda(b.totalSaidasCentavos ?? b.saidasCentavos ?? 0),
          moeda(b.saldoAtualCentavos || 0),
        ].forEach((txt) => {
          const td = document.createElement('td');
          td.textContent = txt;
          tr.appendChild(td);
        });
        tb.appendChild(tr);
      }
    }
    setStatus('statusResFin', '');
  }

  function nfTxt(l) {
    return l?.numero_nf ? `${l.numero_nf}${l.serie_nf ? `/${l.serie_nf}` : ''}` : '—';
  }

  async function consultarCR() {
    setStatus('statusRelCR', 'Consultando Contas a Receber...');
    const tipo = el('crRelTipo').value;
    const params = new URLSearchParams({ tipo });
    if (el('crRelDataIni').value) params.set('dataInicial', el('crRelDataIni').value);
    if (el('crRelDataFim').value) params.set('dataFinal', el('crRelDataFim').value);
    if (el('crRelBusca').value.trim()) params.set('busca', el('crRelBusca').value.trim());

    const data = await api(`/api/financeiro/contas-receber/relatorios?${params.toString()}`);
    const linhas = data.linhas || [];
    el('crRelQtd').textContent = String(linhas.length);
    el('crRelTotal').textContent = moedaReais(data.total || 0);

    const thead = el('theadRelCR');
    const tbody = el('tbodyRelCR');
    thead.replaceChildren();
    tbody.replaceChildren();

    const trH = document.createElement('tr');
    const cols = tipo === 'RECEBIMENTOS_PERIODO'
      ? ['NF', 'Título', 'Cód. Cliente', 'Cliente', 'Descrição', 'Documento', 'Parcela', 'Data Recebimento', 'Forma', 'Valor', 'Usuário']
      : ['NF', 'Título', 'Cód. Cliente', 'Cliente', 'Descrição', 'Documento', 'Próx. Vencimento', 'Valor', 'Recebido', 'Saldo', 'Status'];
    cols.forEach((c) => { const th = document.createElement('th'); th.textContent = c; trH.appendChild(th); });
    thead.appendChild(trH);

    if (!linhas.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = cols.length;
      td.textContent = 'Nenhum registro encontrado para os filtros informados.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      setStatus('statusRelCR', '');
      return;
    }

    for (const l of linhas) {
      const tr = document.createElement('tr');
      const vals = tipo === 'RECEBIMENTOS_PERIODO'
        ? [nfTxt(l), l.titulo || '—', l.cliente_codigo || '—', l.sacado || '—', l.descricao || '—', l.numero_documento || '—', String(l.parcela || '—'), dataBr(l.dataEfetiva), l.forma || '—', moedaReais(l.valor), l.usuario || '—']
        : [nfTxt(l), l.numero || '—', l.cliente_codigo || '—', l.sacado || '—', l.descricao || '—', l.numero_documento || '—', dataBr(l.proximo_vencimento), moeda(l.valor_reconhecido_centavos), moeda(l.recebido_centavos), moeda(l.saldo_centavos), l.status_exibicao || l.status || '—'];
      vals.forEach((v) => { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });
      tbody.appendChild(tr);
    }
    setStatus('statusRelCR', '');
  }

  async function consultarCP() {
    setStatus('statusRelCP', 'Consultando Contas a Pagar...');
    const tipo = el('cpRelTipo').value;
    const params = new URLSearchParams({ tipo });
    if (el('cpRelDataIni').value) params.set('dataInicial', el('cpRelDataIni').value);
    if (el('cpRelDataFim').value) params.set('dataFinal', el('cpRelDataFim').value);
    if (el('cpRelBusca').value.trim()) params.set('q', el('cpRelBusca').value.trim());

    const data = await api(`/api/financeiro/contas-pagar/relatorios?${params.toString()}`);
    const isParcelas = !['PAGAMENTOS_REALIZADOS', 'HISTORICO_ESTORNOS'].includes(tipo);
    const linhas = isParcelas ? (data.parcelas || []) : (data.linhas || []);
    el('cpRelQtd').textContent = String(linhas.length);
    const totalReais = isParcelas
      ? linhas.reduce((s, p) => s + Number(p.valor_parcela_centavos || p.valor_original_centavos || 0) / 100, 0)
      : Number(data.total || 0);
    el('cpRelTotal').textContent = moedaReais(totalReais);

    const thead = el('theadRelCP');
    const tbody = el('tbodyRelCP');
    thead.replaceChildren();
    tbody.replaceChildren();

    const trH = document.createElement('tr');
    const cols = tipo === 'PAGAMENTOS_REALIZADOS'
      ? ['NF', 'Título', 'Fornecedor', 'Parcela', 'Data Pagamento', 'Forma', 'Documento', 'Valor', 'Usuário']
      : (tipo === 'HISTORICO_ESTORNOS'
        ? ['Título', 'Fornecedor', 'Parcela', 'Valor Estornado', 'Justificativa', 'Usuário']
        : ['NF', 'Título', 'Parcela', 'Fornecedor', 'Descrição', 'Vencimento', 'Valor', 'Pago', 'Saldo', 'Status']);
    cols.forEach((c) => { const th = document.createElement('th'); th.textContent = c; trH.appendChild(th); });
    thead.appendChild(trH);

    if (!linhas.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = cols.length;
      td.textContent = 'Nenhum registro encontrado para os filtros informados.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      setStatus('statusRelCP', '');
      return;
    }

    for (const l of linhas) {
      const tr = document.createElement('tr');
      const vals = tipo === 'PAGAMENTOS_REALIZADOS'
        ? [nfTxt(l), l.titulo || '—', l.fornecedor || '—', String(l.parcela || '—'), dataBr(l.dataEfetiva), l.forma || '—', l.documento || '—', moedaReais(l.valor), l.usuario || '—']
        : (tipo === 'HISTORICO_ESTORNOS'
          ? [l.titulo || '—', l.fornecedor || '—', String(l.parcela || '—'), moedaReais(l.valor), l.justificativa || '—', l.usuario || '—']
          : [nfTxt(l), l.conta_numero || l.numero || '—', `${l.numero || ''}/${l.total_parcelas || ''}`, l.fornecedor || l.fornecedor_nome || l.favorecido || '—', l.descricao || '—', dataBr(l.vencimento), moeda(l.valor_parcela_centavos || l.valor_original_centavos), moeda(l.valor_pago_centavos || 0), moeda(l.saldo_centavos || 0), l.status_exibicao || l.status || '—']);
      vals.forEach((v) => { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });
      tbody.appendChild(tr);
    }
    setStatus('statusRelCP', '');
  }

  async function exportarCsvAutenticado(url, nomeArquivo, statusId) {
    setStatus(statusId, 'Gerando CSV...');
    const token = getSessaoToken();
    const resp = await fetch(url, { headers: { 'x-session-token': token } });
    if (resp.status === 401) { window.location.replace('/login.html'); return; }
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.mensagem || err.error || `Erro HTTP ${resp.status}`);
    }
    const blob = await resp.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nomeArquivo;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
    setStatus(statusId, 'CSV exportado com sucesso.');
  }

  el('tabBtnRelResumo')?.addEventListener('click', () => {
    ativarAba('resumo');
    carregarResumo().catch((e) => setStatus('statusResFin', e.message, true));
  });
  el('tabBtnRelCR')?.addEventListener('click', () => {
    ativarAba('cr');
    consultarCR().catch((e) => setStatus('statusRelCR', e.message, true));
  });
  el('tabBtnRelCP')?.addEventListener('click', () => {
    ativarAba('cp');
    consultarCP().catch((e) => setStatus('statusRelCP', e.message, true));
  });

  el('btnAtualizarResFin')?.addEventListener('click', () => carregarResumo().catch((e) => setStatus('statusResFin', e.message, true)));
  el('btnExportarResFinCsv')?.addEventListener('click', () => {
    if (!ultimasContasResumo.length) return setStatus('statusResFin', 'Nenhuma conta carregada para exportar.', true);
    const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const num = (c) => (Number(c || 0) / 100).toFixed(2).replace('.', ',');
    const linhas = [
      ['Conta', 'Banco', 'Saldo_Inicial_BRL', 'Entradas_BRL', 'Saidas_BRL', 'Saldo_Atual_BRL'],
      ...ultimasContasResumo.map((b) => [
        b.nome || b.nomeBanco || '',
        b.nomeBanco || b.bancoNome || b.codigo || '',
        num(b.saldoInicialCentavos),
        num(b.totalEntradasCentavos ?? b.entradasCentavos ?? 0),
        num(b.totalSaidasCentavos ?? b.saidasCentavos ?? 0),
        num(b.saldoAtualCentavos),
      ]),
    ];
    const csv = '\uFEFF' + linhas.map((l) => l.map(escCsv).join(';')).join('\r\n') + '\r\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `resumo-bancos-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });
  el('btnConsultarRelCR')?.addEventListener('click', () => consultarCR().catch((e) => setStatus('statusRelCR', e.message, true)));
  el('btnConsultarRelCP')?.addEventListener('click', () => consultarCP().catch((e) => setStatus('statusRelCP', e.message, true)));
  el('btnImprimirRelFin')?.addEventListener('click', () => window.print());

  el('btnExportarRelCR')?.addEventListener('click', () => {
    const tipo = el('crRelTipo').value;
    const p = new URLSearchParams({ tipo });
    if (el('crRelDataIni').value) p.set('dataInicial', el('crRelDataIni').value);
    if (el('crRelDataFim').value) p.set('dataFinal', el('crRelDataFim').value);
    if (el('crRelBusca').value.trim()) p.set('busca', el('crRelBusca').value.trim());
    exportarCsvAutenticado(`/api/financeiro/contas-receber/relatorios/exportar?${p.toString()}`, `relatorio-contas-receber-${tipo.toLowerCase()}.csv`, 'statusRelCR')
      .catch((e) => setStatus('statusRelCR', e.message, true));
  });

  el('btnExportarRelCP')?.addEventListener('click', () => {
    const tipo = el('cpRelTipo').value;
    const p = new URLSearchParams({ tipo });
    if (el('cpRelDataIni').value) p.set('dataInicial', el('cpRelDataIni').value);
    if (el('cpRelDataFim').value) p.set('dataFinal', el('cpRelDataFim').value);
    if (el('cpRelBusca').value.trim()) p.set('q', el('cpRelBusca').value.trim());
    exportarCsvAutenticado(`/api/financeiro/contas-pagar/relatorios/exportar?${p.toString()}`, `relatorio-contas-pagar-${tipo.toLowerCase()}.csv`, 'statusRelCP')
      .catch((e) => setStatus('statusRelCP', e.message, true));
  });

  const hoje = new Date();
  const iniMes = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString().slice(0, 10);
  const fimMes = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).toISOString().slice(0, 10);
  if (el('resFinDataIni')) el('resFinDataIni').value = iniMes;
  if (el('resFinDataFim')) el('resFinDataFim').value = fimMes;

  ativarAba('resumo');
  carregarResumo().catch((e) => setStatus('statusResFin', e.message, true));
})();
