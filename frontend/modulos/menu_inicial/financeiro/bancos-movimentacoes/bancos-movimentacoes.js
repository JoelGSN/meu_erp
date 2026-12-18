(function () {
  const fmt = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const hoje = new Date().toISOString().slice(0, 10);
  document.getElementById('trData').value = hoje;

  async function api(url, opts = {}) {
    const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.error || `Erro HTTP ${r.status}`);
    return data;
  }

  async function carregarTudo() {
    const [saldosRes, movsRes] = await Promise.all([
      api('/api/financeiro/bancos/saldos'),
      api('/api/financeiro/bancos/movimentacoes?limite=100'),
    ]);

    const contas = saldosRes.contas || [];
    const tbB = document.getElementById('tbodyBancos');
    const selO = document.getElementById('trOrigem');
    const selD = document.getElementById('trDestino');
    tbB.innerHTML = '';
    selO.innerHTML = '';
    selD.innerHTML = '';

    for (const c of contas) {
      const opt1 = new Option(`${c.nome} (${fmt(c.saldoAtualCentavos)})`, c.id);
      const opt2 = new Option(`${c.nome} (${fmt(c.saldoAtualCentavos)})`, c.id);
      selO.add(opt1);
      selD.add(opt2);

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${c.nome}</td>
        <td>${c.nomeBanco}</td>
        <td>${fmt(c.saldoInicialCentavos)}</td>
        <td>${fmt(c.totalEntradasCentavos)}</td>
        <td>${fmt(c.totalSaidasCentavos)}</td>
        <td><strong>${fmt(c.saldoAtualCentavos)}</strong></td>
        <td><button type="button" class="sec btn-saldo" data-id="${c.id}">Definir Saldo Inicial</button></td>
      `;
      tr.querySelector('.btn-saldo').addEventListener('click', async () => {
        const valor = prompt(`Saldo inicial para ${c.nome} (R$):`, (c.saldoInicialCentavos / 100).toFixed(2).replace('.', ','));
        if (valor === null) return;
        try {
          await api(`/api/financeiro/bancos/${c.id}/saldo-inicial`, {
            method: 'PUT',
            body: JSON.stringify({ saldoInicial: valor, dataSaldoInicial: hoje }),
          });
          await carregarTudo();
        } catch (e) { alert(e.message); }
      });
      tbB.appendChild(tr);
    }

    const tbM = document.getElementById('tbodyMovs');
    tbM.innerHTML = '';
    for (const m of movsRes.movimentacoes || []) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${m.data_movimentacao}</td>
        <td>${m.banco_nome}</td>
        <td>${m.tipo}</td>
        <td>${m.descricao}</td>
        <td>${m.origem_modulo}</td>
        <td>${m.efeito === 1 ? '+' : '-'}${fmt(m.valor_centavos)}</td>
      `;
      tbM.appendChild(tr);
    }
  }

  document.getElementById('formTransferencia').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = document.getElementById('msgTransf');
    msg.textContent = 'Processando...';
    try {
      await api('/api/financeiro/bancos/transferencias', {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: crypto.randomUUID(),
          bancoOrigemId: document.getElementById('trOrigem').value,
          bancoDestinoId: document.getElementById('trDestino').value,
          valor: document.getElementById('trValor').value,
          dataTransferencia: document.getElementById('trData').value,
          descricao: document.getElementById('trDescricao').value,
        }),
      });
      msg.textContent = 'Transferência concluída!';
      document.getElementById('trValor').value = '';
      await carregarTudo();
    } catch (e) {
      msg.textContent = e.message;
    }
  });

  carregarTudo().catch(console.error);
})();
