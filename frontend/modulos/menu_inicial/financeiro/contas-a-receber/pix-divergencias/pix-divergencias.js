(function () {
  const fmt = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  async function api(url, opts = {}) {
    const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.error || `Erro HTTP ${r.status}`);
    return data;
  }

  function criarCelulaTexto(texto, title = '') {
    const td = document.createElement('td');
    td.textContent = texto;
    if (title) td.title = title;
    return td;
  }

  async function carregar() {
    const params = new URLSearchParams();
    params.set('status', document.getElementById('filtroStatusDiv').value);
    const di = document.getElementById('filtroIniDiv').value;
    const df = document.getElementById('filtroFimDiv').value;
    if (di) params.set('dataInicial', di);
    if (df) params.set('dataFinal', df);

    const { divergencias } = await api(`/api/financeiro/pix/divergencias?${params.toString()}`);
    const tbody = document.getElementById('tbodyDivergencias');
    const linhas = [];

    for (const d of divergencias || []) {
      const tr = document.createElement('tr');
      const podeReprocessar = d.status === 'PENDENTE';
      const statusTexto = d.resolucao_tipo ? `${d.status} (${d.resolucao_tipo})` : String(d.status || '');
      const saldoTexto = d.valor_titulo_saldo_centavos != null ? fmt(d.valor_titulo_saldo_centavos) : '—';

      tr.append(
        criarCelulaTexto(String(d.cobranca_pix_id || ''), String(d.detalhes || '')),
        criarCelulaTexto(String(d.numero_titulo || '—')),
        criarCelulaTexto(String(d.motivo || '')),
        criarCelulaTexto(fmt(d.valor_pix_centavos)),
        criarCelulaTexto(saldoTexto),
        criarCelulaTexto(statusTexto),
        criarCelulaTexto(String(d.tentativas || 1)),
        criarCelulaTexto(String(d.ultima_tentativa_em || d.atualizado_em || ''))
      );

      const tdAcao = document.createElement('td');
      if (podeReprocessar) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-rep';
        btn.dataset.id = String(d.id || '');
        btn.textContent = 'Reprocessar';
        btn.addEventListener('click', async () => {
          const msg = document.getElementById('statusDivMsg');
          msg.textContent = 'Reprocessando...';
          try {
            const res = await api(`/api/financeiro/pix/divergencias/${encodeURIComponent(d.id)}/reprocessar`, { method: 'POST' });
            msg.textContent = res.resultado?.sincronizado
              ? 'Divergência regularizada com sucesso.'
              : `Divergência mantida: ${res.resultado?.motivo || 'pendente'}`;
            await carregar();
          } catch (e) {
            msg.textContent = e.message;
          }
        });
        tdAcao.appendChild(btn);
      } else {
        tdAcao.textContent = '—';
      }
      tr.appendChild(tdAcao);
      linhas.push(tr);
    }

    tbody.replaceChildren(...linhas);
  }

  document.getElementById('btnAtualizarDiv').addEventListener('click', carregar);
  carregar().catch(console.error);
})();
