(function () {
  const fmt = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const hoje = new Date().toISOString().slice(0, 10);
  document.getElementById('dataEmissao').value = hoje;
  document.getElementById('primeiroVencimento').value = hoje;

  let bancosCache = [];
  let contaAtual = null;

  async function api(url, opts = {}) {
    const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.error || `Erro HTTP ${r.status}`);
    return data;
  }

  async function carregarBancos() {
    try {
      const r = await api('/api/cadastros/bancos');
      bancosCache = r.bancos || r.contas || [];
    } catch { bancosCache = []; }
  }

  async function carregarLista() {
    const params = new URLSearchParams();
    const busca = document.getElementById('filtroBusca').value.trim();
    const status = document.getElementById('filtroStatus').value;
    const di = document.getElementById('filtroDataInicial').value;
    const df = document.getElementById('filtroDataFinal').value;
    if (busca) params.set('busca', busca);
    if (status && status !== 'TODOS') params.set('status', status);
    if (di) params.set('dataInicial', di);
    if (df) params.set('dataFinal', df);

    const data = await api(`/api/financeiro/contas-receber?${params.toString()}`);
    document.getElementById('indTotalTitulos').textContent = String(data.resumo?.totalTitulos || 0);
    document.getElementById('indEmAberto').textContent = fmt(data.resumo?.emAbertoCentavos || 0);
    document.getElementById('indVencido').textContent = fmt(data.resumo?.vencidoCentavos || 0);
    document.getElementById('indRecebido').textContent = fmt(data.resumo?.recebidoCentavos || 0);

    const tbody = document.getElementById('tbodyContasReceber');
    tbody.innerHTML = '';
    for (const c of data.contas || []) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${c.numero}</td>
        <td>${c.sacado}</td>
        <td>${c.descricao}</td>
        <td>${c.proximo_vencimento || '—'}</td>
        <td>${fmt(c.valor_reconhecido_centavos)}</td>
        <td>${fmt(c.recebido_centavos)}</td>
        <td>${fmt(c.saldo_centavos)}</td>
        <td>${c.status_exibicao || c.status}</td>
        <td><button type="button" class="sec btn-ver" data-id="${c.id}">Detalhes</button></td>
      `;
      tr.querySelector('.btn-ver').addEventListener('click', () => abrirDetalhes(c.id));
      tbody.appendChild(tr);
    }
  }

  async function abrirDetalhes(id) {
    const { conta } = await api(`/api/financeiro/contas-receber/${id}`);
    contaAtual = conta;
    const painel = document.getElementById('painelDetalheCR');
    painel.hidden = false;
    document.getElementById('detNumero').textContent = conta.numero;
    document.getElementById('detResumo').textContent = `${conta.sacado} — ${conta.descricao} | Saldo: ${fmt(conta.saldo_centavos)}`;

    const tbP = document.getElementById('tbodyParcelas');
    tbP.innerHTML = '';
    for (const p of conta.parcelas || []) {
      const tr = document.createElement('tr');
      const podeBaixar = conta.status !== 'CANCELADO' && Number(p.saldo_centavos) > 0;
      tr.innerHTML = `
        <td>${p.numero}/${p.total_parcelas}</td>
        <td>${p.vencimento}</td>
        <td>${fmt(p.valor_original_centavos)}</td>
        <td>${fmt(p.recebido_centavos)}</td>
        <td>${fmt(p.saldo_centavos)}</td>
        <td>${p.status}</td>
        <td>${podeBaixar ? `<button type="button" class="btn-baixar" data-pid="${p.id}" data-saldo="${p.saldo_centavos}">Receber</button>` : '—'}</td>
      `;
      const btn = tr.querySelector('.btn-baixar');
      if (btn) {
        btn.addEventListener('click', async () => {
          const valorStr = prompt('Valor a receber (R$):', (Number(p.saldo_centavos) / 100).toFixed(2).replace('.', ','));
          if (!valorStr) return;
          const bancoId = bancosCache[0]?.id || '';
          const bancoEscolhido = bancosCache.length
            ? prompt(`ID da conta bancária (deixe vazio para ${bancosCache[0].nome_banco || bancosCache[0].nome || bancoId}):`, bancoId)
            : '';
          try {
            await api(`/api/financeiro/contas-receber/${conta.id}/parcelas/${p.id}/receber`, {
              method: 'POST',
              body: JSON.stringify({
                operacaoId: crypto.randomUUID(),
                valor: valorStr,
                formaPagamento: 'PIX',
                dataRecebimento: hoje,
                contaBancariaId: bancoEscolhido || null,
              }),
            });
            await abrirDetalhes(conta.id);
            await carregarLista();
          } catch (e) { alert(e.message); }
        });
      }
      tbP.appendChild(tr);
    }

    const tbR = document.getElementById('tbodyRecebimentos');
    tbR.innerHTML = '';
    for (const r of conta.recebimentos || []) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${r.data_recebimento}</td>
        <td>${r.tipo}</td>
        <td>${r.parcela_numero}</td>
        <td>${r.banco_nome || '—'}</td>
        <td>${r.forma_pagamento}</td>
        <td>${fmt(r.valor_centavos)}</td>
        <td>${r.usuario_nome}</td>
        <td>${r.tipo === 'RECEBIMENTO' ? `<button type="button" class="sec btn-est" data-rid="${r.id}">Estornar</button>` : '—'}</td>
      `;
      const btnEst = tr.querySelector('.btn-est');
      if (btnEst) {
        btnEst.addEventListener('click', async () => {
          const justificativa = prompt('Justificativa do estorno:');
          if (!justificativa) return;
          try {
            await api(`/api/financeiro/contas-receber/${conta.id}/recebimentos/${r.id}/estorno`, {
              method: 'POST',
              body: JSON.stringify({ operacaoId: crypto.randomUUID(), justificativa }),
            });
            await abrirDetalhes(conta.id);
            await carregarLista();
          } catch (e) { alert(e.message); }
        });
      }
      tbR.appendChild(tr);
    }
  }

  document.getElementById('formNovoTitulo').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = document.getElementById('msgNovoTitulo');
    msg.textContent = 'Salvando...';
    try {
      const res = await api('/api/financeiro/contas-receber', {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: crypto.randomUUID(),
          sacado: document.getElementById('sacado').value,
          descricao: document.getElementById('descricao').value,
          origem: document.getElementById('origem').value,
          valorOriginal: document.getElementById('valorOriginal').value,
          dataEmissao: document.getElementById('dataEmissao').value,
          primeiroVencimento: document.getElementById('primeiroVencimento').value,
          quantidadeParcelas: Number(document.getElementById('quantidadeParcelas').value || 1),
          intervaloDias: Number(document.getElementById('intervaloDias').value || 30),
          numeroDocumento: document.getElementById('numeroDocumento').value,
        }),
      });
      msg.textContent = `Título ${res.conta.numero} lançado!`;
      ev.target.reset();
      document.getElementById('dataEmissao').value = hoje;
      document.getElementById('primeiroVencimento').value = hoje;
      await carregarLista();
    } catch (e) {
      msg.textContent = e.message;
    }
  });

  document.getElementById('btnAtualizar').addEventListener('click', carregarLista);
  carregarBancos().then(carregarLista).catch(console.error);
})();
