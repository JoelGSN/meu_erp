(function () {
  const fmt = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const hoje = new Date().toISOString().slice(0, 10);
  document.getElementById('fcDataInicial').value = `${hoje.slice(0, 7)}-01`;
  document.getElementById('fcDataFinal').value = hoje;

  async function api(url) {
    const r = await fetch(url);
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.error || `Erro HTTP ${r.status}`);
    return data;
  }

  async function carregarBancos() {
    try {
      const r = await api('/api/cadastros/bancos');
      const sel = document.getElementById('fcBanco');
      for (const b of r.bancos || r.contas || []) {
        sel.add(new Option(b.nome_identificacao || b.nome_banco || b.id, b.id));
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
        <td>${s.periodo}</td>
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
        <td>${l.data_movimento}</td>
        <td>${l.tipo}</td>
        <td>${l.origem_modulo}</td>
        <td>${l.banco_nome || '—'}</td>
        <td>${l.descricao}</td>
        <td>${l.tipo === 'ENTRADA' ? '+' : '-'}${fmt(l.valor_centavos)}</td>
      `;
      tbL.appendChild(tr);
    }
  }

  document.getElementById('btnAtualizarFC').addEventListener('click', carregarFluxo);
  carregarBancos().then(carregarFluxo).catch(console.error);
})();
