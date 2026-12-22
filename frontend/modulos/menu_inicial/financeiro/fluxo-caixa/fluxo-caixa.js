(function () {
  const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fmt = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const dataBr = (iso) => {
    const t = String(iso || '').trim();
    const m3 = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m3) return `${m3[3]}/${m3[2]}/${m3[1]}`;
    const m2 = t.match(/^(\d{4})-(\d{2})$/);
    if (m2) return `${m2[2]}/${m2[1]}`;
    return t || '—';
  };
  const hoje = new Date().toISOString().slice(0, 10);
  document.getElementById('fcDataInicial').value = `${hoje.slice(0, 7)}-01`;
  document.getElementById('fcDataFinal').value = hoje;

  async function api(url) {
    const token = sessionStorage.getItem('api_banco_sessao_token') || '';
    const r = await fetch(url, { headers: { 'x-session-token': token } });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) window.location.replace('/login.html');
    if (!r.ok || data.ok === false) throw new Error(data.error || `Erro HTTP ${r.status}`);
    return data;
  }

  let ultimoFluxo = null;
  function baixarCsv(nomeArquivo, linhas) {
    const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = '\uFEFF' + linhas.map((l) => l.map(escCsv).join(';')).join('\r\n') + '\r\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nomeArquivo;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function carregarBancos() {
    try {
      const r = await api('/api/cadastros/bancos');
      const sel = document.getElementById('fcBanco');
      for (const b of r.bancos || r.contas || []) {
        const nomeConta = b.nomeIdentificacao || b.nomeBanco || b.nome || b.nome_identificacao || b.nome_banco || 'Conta';
        sel.add(new Option(nomeConta, b.id));
      }
    } catch {}
  }

  async function carregarFluxo() {
    const params = new URLSearchParams({
      dataInicial: document.getElementById('fcDataInicial').value,
      dataFinal: document.getElementById('fcDataFinal').value,
      agrupamento: document.getElementById('fcAgrupamento').value,
    });
    const bancoId = document.getElementById('fcBanco').value;
    if (bancoId) params.set('bancoId', bancoId);

    const data = await api(`/api/financeiro/fluxo-caixa?${params.toString()}`);
    ultimoFluxo = data;
    const r = data.resumo || {};
    document.getElementById('fcSaldoInicial').textContent = fmt(r.saldoInicialCentavos);
    document.getElementById('fcEntradas').textContent = fmt(r.entradasRealizadasCentavos);
    document.getElementById('fcSaidas').textContent = fmt(r.saidasRealizadasCentavos);
    document.getElementById('fcSaldoFinal').textContent = fmt(r.saldoFinalCentavos);
    document.getElementById('fcRecPrev').textContent = fmt(r.recebimentosPrevistosCentavos);
    document.getElementById('fcPagPrev').textContent = fmt(r.pagamentosPrevistosCentavos);
    document.getElementById('fcSaldoProj').textContent = fmt(r.saldoProjetadoCentavos);

    const tbS = document.getElementById('tbodySerieFC');
    tbS.innerHTML = '';
    for (const s of data.serie || []) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${esc(dataBr(s.periodo))}</td>
        <td>${fmt(s.entradasRealizadasCentavos)}</td>
        <td>${fmt(s.saidasRealizadasCentavos)}</td>
        <td><strong>${fmt(s.saldoRealizadoAcumuladoCentavos)}</strong></td>
        <td>${fmt(s.recebimentosPrevistosCentavos)}</td>
        <td>${fmt(s.pagamentosPrevistosCentavos)}</td>
        <td><strong>${fmt(s.saldoProjetadoAcumuladoCentavos)}</strong></td>
      `;
      tbS.appendChild(tr);
    }

    const tbL = document.getElementById('tbodyLancamentosFC');
    tbL.innerHTML = '';
    for (const l of data.lancamentosRealizados || []) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${esc(dataBr(l.data_movimento))}</td>
        <td>${esc(l.tipo)}</td>
        <td>${esc(l.origem_modulo)}</td>
        <td>${esc(l.banco_nome || '—')}</td>
        <td>${esc(l.descricao)}</td>
        <td>${l.tipo === 'ENTRADA' ? '+' : '-'}${fmt(l.valor_centavos)}</td>
      `;
      tbL.appendChild(tr);
    }
  }

  document.getElementById('btnAtualizarFC').addEventListener('click', () => carregarFluxo().catch(console.error));
  document.getElementById('btnExportarCsvFC')?.addEventListener('click', () => {
    if (!ultimoFluxo?.serie?.length) return alert('Gere o fluxo de caixa antes de exportar.');
    const num = (c) => (Number(c || 0) / 100).toFixed(2).replace('.', ',');
    const linhas = [
      ['Periodo', 'Entradas_Realizadas_BRL', 'Saidas_Realizadas_BRL', 'Saldo_Realizado_Acum_BRL', 'Recebimentos_Previstos_BRL', 'Pagamentos_Previstos_BRL', 'Saldo_Projetado_Acum_BRL'],
      ...ultimoFluxo.serie.map((s) => [
        dataBr(s.periodo),
        num(s.entradasRealizadasCentavos),
        num(s.saidasRealizadasCentavos),
        num(s.saldoRealizadoAcumuladoCentavos),
        num(s.recebimentosPrevistosCentavos),
        num(s.pagamentosPrevistosCentavos),
        num(s.saldoProjetadoAcumuladoCentavos),
      ]),
    ];
    baixarCsv(`fluxo-caixa-serie-${hoje}.csv`, linhas);
  });
  document.getElementById('btnExportarLancCsvFC')?.addEventListener('click', () => {
    if (!ultimoFluxo?.lancamentosRealizados?.length) return alert('Nenhum lançamento realizado para exportar.');
    const num = (c) => (Number(c || 0) / 100).toFixed(2).replace('.', ',');
    const linhas = [
      ['Data', 'Tipo', 'Origem', 'Banco', 'Descricao', 'Valor_Assinado_BRL'],
      ...ultimoFluxo.lancamentosRealizados.map((l) => [
        dataBr(l.data_movimento),
        l.tipo,
        l.origem_modulo,
        l.banco_nome || '',
        l.descricao,
        num(l.tipo === 'ENTRADA' ? Number(l.valor_centavos || 0) : -Number(l.valor_centavos || 0)),
      ]),
    ];
    baixarCsv(`fluxo-caixa-lancamentos-${hoje}.csv`, linhas);
  });
  carregarBancos().then(carregarFluxo).catch(console.error);
})();
