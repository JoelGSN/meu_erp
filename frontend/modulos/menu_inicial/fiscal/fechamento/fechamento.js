(function () {
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'api_banco_sessao_token';
  const token = () => sessionStorage.getItem(TOKEN_KEY) || '';

  function moeda(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  function dataHoraBR(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR');
  }
  function setStatus(msg, erro = false) {
    const el = $('statusFechamento');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('erro', Boolean(erro));
  }

  async function api(url, options = {}) {
    const resp = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-session-token': token(),
        ...(options.headers || {}),
      },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) window.location.replace('/login.html');
      throw new Error(data.error || `Erro HTTP ${resp.status}`);
    }
    return data;
  }

  function preencherTabela(tbodyId, rows, cols, emptyMsg) {
    const tb = $(tbodyId);
    if (!tb) return;
    tb.replaceChildren();
    if (!rows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = cols;
      td.className = 'empty';
      td.textContent = emptyMsg;
      tr.appendChild(td);
      tb.appendChild(tr);
      return;
    }
    for (const cells of rows) {
      const tr = document.createElement('tr');
      for (const txt of cells) {
        const td = document.createElement('td');
        td.textContent = txt ?? '—';
        tr.appendChild(td);
      }
      tb.appendChild(tr);
    }
  }

  async function carregar() {
    try {
      const data = await api('/api/fiscal/fechamentos');
      const fechamentos = data.fechamentos || [];
      const historico = data.historico || [];

      preencherTabela(
        'tbodyCompetenciasFiscais',
        fechamentos.map((f) => {
          const r = f.resumo;
          const resumoTxt = r
            ? `Vendido: ${moeda(r.totalVendido)} | Recebido: ${moeda(r.totalRecebido)} | Entradas: ${moeda(r.totalNotasEntrada)} | Pago: ${moeda(r.totalPago)}`
            : '—';
          return [
            f.competencia,
            f.status,
            f.fechado_por_nome || '—',
            dataHoraBR(f.fechado_em),
            resumoTxt,
            f.observacoes || '—',
          ];
        }),
        6,
        'Nenhum período fechado ou reaberto até o momento.'
      );

      preencherTabela(
        'tbodyHistoricoFechamentos',
        historico.map((h) => [
          h.competencia,
          h.evento,
          h.usuario_nome || '—',
          dataHoraBR(h.criado_em),
          h.justificativa || '—',
        ]),
        5,
        'Nenhum evento registrado.'
      );
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  async function fechar() {
    const comp = $('fechCompetencia').value;
    if (!comp) { setStatus('Selecione a competência (YYYY-MM).', true); return; }
    const senha = typeof window.solicitarSenhaConfirmacao === 'function'
      ? await window.solicitarSenhaConfirmacao(`Confirme sua senha para FECHAR o período fiscal ${comp} e bloquear alterações:`)
      : window.prompt(`Confirme sua senha para FECHAR o período fiscal ${comp}:`);
    if (!senha) return;
    try {
      await api('/api/fiscal/fechamentos/fechar', {
        method: 'POST',
        body: JSON.stringify({
          competencia: comp,
          observacoes: $('fechJustificativa').value.trim(),
          senhaConfirmacao: senha,
        }),
      });
      setStatus(`Período fiscal ${comp} fechado e bloqueado para alterações.`);
      $('fechJustificativa').value = '';
      await carregar();
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  async function reabrir() {
    const comp = $('fechCompetencia').value;
    const just = $('fechJustificativa').value.trim();
    if (!comp) { setStatus('Selecione a competência (YYYY-MM).', true); return; }
    if (just.length < 5) {
      setStatus('Informe uma justificativa (mínimo 5 caracteres) para reabrir o período.', true);
      $('fechJustificativa').focus();
      return;
    }
    const senha = typeof window.solicitarSenhaConfirmacao === 'function'
      ? await window.solicitarSenhaConfirmacao(`Confirme sua senha para REABRIR o período fiscal ${comp}:`)
      : window.prompt(`Confirme sua senha para REABRIR o período fiscal ${comp}:`);
    if (!senha) return;
    try {
      await api('/api/fiscal/fechamentos/reabrir', {
        method: 'POST',
        body: JSON.stringify({
          competencia: comp,
          justificativa: just,
          senhaConfirmacao: senha,
        }),
      });
      setStatus(`Período fiscal ${comp} reaberto com sucesso.`);
      $('fechJustificativa').value = '';
      await carregar();
    } catch (err) {
      setStatus(err.message, true);
    }
  }

  const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  if ($('fechCompetencia')) $('fechCompetencia').value = hoje.slice(0, 7);

  $('btnFecharCompetencia')?.addEventListener('click', fechar);
  $('btnReabrirCompetencia')?.addEventListener('click', reabrir);
  $('btnAtualizarFechamentos')?.addEventListener('click', carregar);

  if (!token()) {
    window.location.replace('/login.html');
    return;
  }
  carregar();
})();
