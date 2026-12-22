(function () {
  const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fmt = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const dataBr = (iso) => {
    const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || '—');
  };
  const hoje = new Date().toISOString().slice(0, 10);
  document.getElementById('trData').value = hoje;

  function ativarAba(aba) {
    const mapa = {
      saldos: { btn: document.getElementById('tabBtnSaldos'), secs: [document.getElementById('secBancosSaldos')] },
      transferencias: {
        btn: document.getElementById('tabBtnTransferencias'),
        secs: [document.getElementById('secBancosTransferenciaForm'), document.getElementById('secBancosTransferenciaLista')],
      },
      historico: { btn: document.getElementById('tabBtnHistorico'), secs: [document.getElementById('secBancosHistorico')] },
    };
    for (const [chave, cfg] of Object.entries(mapa)) {
      const ativa = chave === aba;
      if (cfg.btn) cfg.btn.classList.toggle('sec', !ativa);
      for (const s of cfg.secs) {
        if (s) s.hidden = !ativa;
      }
    }
  }

  document.getElementById('tabBtnSaldos')?.addEventListener('click', () => ativarAba('saldos'));
  document.getElementById('tabBtnTransferencias')?.addEventListener('click', () => ativarAba('transferencias'));
  document.getElementById('tabBtnHistorico')?.addEventListener('click', () => ativarAba('historico'));

  async function api(url, opts = {}) {
    const token = sessionStorage.getItem('api_banco_sessao_token') || '';
    const r = await fetch(url, {
      ...opts,
      headers: { 'Content-Type': 'application/json', 'x-session-token': token, ...(opts.headers || {}) },
    });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) window.location.replace('/login.html');
    if (!r.ok || data.ok === false) throw new Error(data.error || `Erro HTTP ${r.status}`);
    return data;
  }

  async function pedirSenha(titulo, descricao) {
    if (typeof window.pedirSenhaModal === 'function') {
      return window.pedirSenhaModal({ titulo, descricao, textoConfirmar: 'Confirmar' });
    }
    return window.prompt(descricao);
  }

  function preencherSelectBancos(idSelect, contas, labelTodos) {
    const sel = document.getElementById(idSelect);
    if (!sel) return;
    const atual = sel.value;
    sel.replaceChildren(new Option(labelTodos, ''));
    for (const c of contas) sel.add(new Option(c.nome, c.id));
    if (atual && contas.some((c) => c.id === atual)) sel.value = atual;
  }

  function queryFiltrosMovs() {
    const p = new URLSearchParams({ limite: '300' });
    const bancoId = document.getElementById('filtroMovBanco')?.value || '';
    const dataInicial = document.getElementById('filtroMovDataIni')?.value || '';
    const dataFinal = document.getElementById('filtroMovDataFim')?.value || '';
    const origem = document.getElementById('filtroMovOrigem')?.value || '';
    const bancoOrigemId = document.getElementById('filtroMovBancoOrigem')?.value || '';
    const bancoDestinoId = document.getElementById('filtroMovBancoDestino')?.value || '';
    const busca = document.getElementById('filtroMovBusca')?.value.trim() || '';
    if (bancoId) p.set('bancoId', bancoId);
    if (dataInicial) p.set('dataInicial', dataInicial);
    if (dataFinal) p.set('dataFinal', dataFinal);
    if (origem) p.set('origem', origem);
    if (bancoOrigemId) p.set('bancoOrigemId', bancoOrigemId);
    if (bancoDestinoId) p.set('bancoDestinoId', bancoDestinoId);
    if (busca) p.set('busca', busca);
    return p.toString();
  }

  function abrirModalEditarMov(m) {
    document.getElementById('editMovId').value = m.id;
    document.getElementById('editMovData').value = String(m.data_movimentacao || '').slice(0, 10);
    document.getElementById('editMovValor').value = (Number(m.valor_centavos || 0) / 100).toFixed(2).replace('.', ',');
    document.getElementById('editMovDesc').value = m.descricao || '';
    document.getElementById('statusEditMov').textContent = '';
    document.getElementById('dlgEditarMovBanco').showModal();
  }

  async function excluirMovimentacao(m) {
    const ok = await confirmarTransferenciaModal(
      `Tem certeza que deseja excluir a movimentação "${m.descricao}" (${dataBr(m.data_movimentacao)} · ${fmt(m.valor_centavos)})?`,
      { titulo: 'Confirmar Exclusão', textoConfirmar: 'Sim, excluir', corConfirmar: '#dc2626' }
    );
    if (!ok) return;
    const senhaConfirmacao = await pedirSenha(
      'Excluir Movimentação',
      `Confirme sua senha para excluir "${m.descricao}" (${fmt(m.valor_centavos)})?`
    );
    if (!senhaConfirmacao) return;
    try {
      await api(`/api/financeiro/bancos/movimentacoes/${encodeURIComponent(m.id)}`, {
        method: 'DELETE',
        body: JSON.stringify({ senhaConfirmacao }),
      });
      await carregarTudo();
    } catch (e) {
      alert(e.message);
    }
  }

  async function excluirTransferencia(t) {
    const ok = await confirmarTransferenciaModal(
      `Tem certeza que deseja excluir a transferência de "${t.banco_origem_nome}" para "${t.banco_destino_nome}" (${dataBr(t.data_transferencia)} · ${fmt(t.valor_centavos)})?`,
      { titulo: 'Confirmar Exclusão', textoConfirmar: 'Sim, excluir', corConfirmar: '#dc2626' }
    );
    if (!ok) return;
    const senhaConfirmacao = await pedirSenha(
      'Excluir Transferência',
      `Confirme sua senha para excluir a transferência de ${t.banco_origem_nome} para ${t.banco_destino_nome} (${fmt(t.valor_centavos)})?`
    );
    if (!senhaConfirmacao) return;
    try {
      await api(`/api/financeiro/bancos/transferencias/${encodeURIComponent(t.id)}`, {
        method: 'DELETE',
        body: JSON.stringify({ senhaConfirmacao }),
      });
      await carregarTudo();
    } catch (e) {
      alert(e.message);
    }
  }

  async function carregarTudo() {
    const [saldosRes, movsRes] = await Promise.all([
      api('/api/financeiro/bancos/saldos'),
      api(`/api/financeiro/bancos/movimentacoes?${queryFiltrosMovs()}`),
    ]);

    const contas = saldosRes.contas || [];
    const tbB = document.getElementById('tbodyBancos');
    const selO = document.getElementById('trOrigem');
    const selD = document.getElementById('trDestino');
    tbB.replaceChildren();
    selO.replaceChildren();
    selD.replaceChildren();

    preencherSelectBancos('filtroMovBanco', contas, 'Todos os bancos');
    preencherSelectBancos('filtroMovBancoOrigem', contas, 'Qualquer origem');
    preencherSelectBancos('filtroMovBancoDestino', contas, 'Qualquer destino');

    for (const c of contas) {
      selO.add(new Option(`${c.nome} (${fmt(c.saldoAtualCentavos)})`, c.id));
      selD.add(new Option(`${c.nome} (${fmt(c.saldoAtualCentavos)})`, c.id));

      const tr = document.createElement('tr');
      [c.nome, c.nomeBanco, fmt(c.saldoInicialCentavos), fmt(c.totalEntradasCentavos), fmt(c.totalSaidasCentavos)].forEach((v) => {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      });
      const tdSal = document.createElement('td');
      const st = document.createElement('strong');
      st.textContent = fmt(c.saldoAtualCentavos);
      tdSal.appendChild(st);
      const tdAc = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sec btn-saldo';
      btn.textContent = 'Definir Saldo Inicial';
      btn.addEventListener('click', async () => {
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
      tdAc.appendChild(btn);
      tr.append(tdSal, tdAc);
      tbB.appendChild(tr);
    }

    const movs = movsRes.movimentacoes || [];
    const stMovs = document.getElementById('statusMovs');
    if (stMovs) stMovs.textContent = `${movs.length} movimentação(ões) exibida(s).`;

    const tbM = document.getElementById('tbodyMovs');
    tbM.replaceChildren();
    if (!movs.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 8;
      td.textContent = 'Nenhuma movimentação encontrada para os filtros informados.';
      tr.appendChild(td);
      tbM.appendChild(tr);
    } else {
      for (const m of movs) {
        const tr = document.createElement('tr');
        const statusLinha = m.statusLinha || 'ATIVA';
        if (statusLinha === 'CANCELADA') tr.style.opacity = '0.62';
        [
          dataBr(m.data_movimentacao),
          m.banco_nome,
          m.tipo,
          m.descricao,
          m.origem_modulo,
          `${m.efeito === 1 ? '+' : '-'}${fmt(m.valor_centavos)}`,
        ].forEach((val) => {
          const td = document.createElement('td');
          td.textContent = val;
          tr.appendChild(td);
        });
        const tdStatus = document.createElement('td');
        const sp = document.createElement('span');
        sp.textContent = statusLinha;
        sp.style.cssText = statusLinha === 'CANCELADA'
          ? 'padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;background:rgba(239,68,68,0.18);color:#fca5a5;'
          : (statusLinha === 'ESTORNO'
            ? 'padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;background:rgba(234,179,8,0.18);color:#fde047;'
            : 'padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;background:rgba(34,197,94,0.18);color:#86efac;');
        tdStatus.appendChild(sp);
        tr.appendChild(tdStatus);

        const tdAc = document.createElement('td');
        tdAc.style.display = 'flex';
        tdAc.style.gap = '6px';
        const origemUp = String(m.origem_modulo || '').toUpperCase();
        const bloqueadoOrigem = ['CONTAS_PAGAR', 'CONTAS_RECEBER', 'ESTORNO_BANCO'].includes(origemUp) || statusLinha !== 'ATIVA';
        if (!bloqueadoOrigem && !m.ehTransferenciaInterna) {
          const btnEd = document.createElement('button');
          btnEd.type = 'button';
          btnEd.className = 'sec';
          btnEd.textContent = 'Editar';
          btnEd.style.width = 'auto';
          btnEd.addEventListener('click', () => abrirModalEditarMov(m));
          tdAc.appendChild(btnEd);
        }
        if (!bloqueadoOrigem) {
          const btnEx = document.createElement('button');
          btnEx.type = 'button';
          btnEx.className = 'sec';
          btnEx.textContent = 'Excluir';
          btnEx.style.width = 'auto';
          btnEx.addEventListener('click', () => excluirMovimentacao(m));
          tdAc.appendChild(btnEx);
        }
        if (!tdAc.children.length) tdAc.textContent = '—';
        tr.appendChild(tdAc);
        tbM.appendChild(tr);
      }
    }

    const tbT = document.getElementById('tbodyTransfs');
    if (tbT) {
      const transfs = movsRes.transferencias || [];
      tbT.replaceChildren();
      if (!transfs.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 7;
        td.textContent = 'Nenhuma transferência encontrada.';
        tr.appendChild(td);
        tbT.appendChild(tr);
      } else {
        for (const t of transfs) {
          const tr = document.createElement('tr');
          const statusLinha = t.statusLinha || 'ATIVA';
          if (statusLinha === 'CANCELADA') tr.style.opacity = '0.62';
          [
            dataBr(t.data_transferencia),
            t.banco_origem_nome,
            t.banco_destino_nome,
            t.descricao || '—',
            fmt(t.valor_centavos),
          ].forEach((val) => {
            const td = document.createElement('td');
            td.textContent = val;
            tr.appendChild(td);
          });
          const tdStatus = document.createElement('td');
          const sp = document.createElement('span');
          sp.textContent = statusLinha;
          sp.style.cssText = statusLinha === 'CANCELADA'
            ? 'padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;background:rgba(239,68,68,0.18);color:#fca5a5;'
            : 'padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;background:rgba(34,197,94,0.18);color:#86efac;';
          tdStatus.appendChild(sp);
          tr.appendChild(tdStatus);

          const tdAc = document.createElement('td');
          if (statusLinha === 'ATIVA') {
            const btnEx = document.createElement('button');
            btnEx.type = 'button';
            btnEx.className = 'sec';
            btnEx.textContent = 'Excluir';
            btnEx.style.width = 'auto';
            btnEx.addEventListener('click', () => excluirTransferencia(t));
            tdAc.appendChild(btnEx);
          } else {
            tdAc.textContent = '—';
          }
          tr.appendChild(tdAc);
          tbT.appendChild(tr);
        }
      }
    }
  }

  function confirmarTransferenciaModal(mensagem, { titulo = 'Confirmar Transferência', textoConfirmar = 'Sim, transferir', corConfirmar = '' } = {}) {
    const dlg = document.getElementById('dlgConfirmarTransfBanco');
    const titEl = document.getElementById('tituloConfirmarTransfBanco');
    const msgEl = document.getElementById('msgConfirmarTransfBanco');
    const btnSim = document.getElementById('btnConfirmarTransfBanco');
    const btnNao = document.getElementById('btnCancelarTransfBanco');
    if (!dlg || typeof dlg.showModal !== 'function') {
      return Promise.resolve(window.confirm(mensagem));
    }
    return new Promise((resolve) => {
      if (titEl) {
        titEl.textContent = titulo;
        titEl.style.color = corConfirmar ? '#fca5a5' : '#38bdf8';
      }
      if (msgEl) msgEl.textContent = mensagem;
      if (btnSim) {
        btnSim.textContent = textoConfirmar;
        btnSim.style.background = corConfirmar || '';
        btnSim.style.borderColor = corConfirmar || '';
      }
      const finalizar = (ok) => {
        if (dlg.open) dlg.close();
        resolve(ok);
      };
      btnNao.onclick = () => finalizar(false);
      btnSim.onclick = () => finalizar(true);
      dlg.oncancel = () => finalizar(false);
      dlg.showModal();
    });
  }

  document.getElementById('formTransferencia').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const selO = document.getElementById('trOrigem');
    const selD = document.getElementById('trDestino');
    const nomeO = selO?.options[selO.selectedIndex]?.textContent || 'Origem';
    const nomeD = selD?.options[selD.selectedIndex]?.textContent || 'Destino';
    const valorTxt = document.getElementById('trValor').value.trim();
    const dataTxt = dataBr(document.getElementById('trData').value);
    const msg = document.getElementById('msgTransf');

    const confirmado = await confirmarTransferenciaModal(
      `Tem certeza que deseja transferir R$ ${valorTxt} de "${nomeO}" para "${nomeD}" na data ${dataTxt}?`
    );
    if (!confirmado) {
      msg.textContent = 'Transferência cancelada.';
      return;
    }

    msg.textContent = 'Processando...';
    try {
      await api('/api/financeiro/bancos/transferencias', {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: crypto.randomUUID(),
          bancoOrigemId: selO.value,
          bancoDestinoId: selD.value,
          valor: valorTxt,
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

  document.getElementById('btnFiltrarMovs')?.addEventListener('click', () => carregarTudo().catch(console.error));
  document.getElementById('btnLimparMovs')?.addEventListener('click', () => {
    ['filtroMovBanco', 'filtroMovDataIni', 'filtroMovDataFim', 'filtroMovOrigem', 'filtroMovBancoOrigem', 'filtroMovBancoDestino', 'filtroMovBusca']
      .forEach((id) => { const e = document.getElementById(id); if (e) e.value = ''; });
    ativarAba('saldos');
  carregarTudo().catch(console.error);
  });
  document.getElementById('filtroMovBusca')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      ativarAba('saldos');
  carregarTudo().catch(console.error);
    }
  });

  document.getElementById('btnCancelarEditMov')?.addEventListener('click', () => document.getElementById('dlgEditarMovBanco')?.close());
  document.getElementById('formEditarMovBanco')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const st = document.getElementById('statusEditMov');
    st.textContent = 'Salvando...';
    try {
      await api(`/api/financeiro/bancos/movimentacoes/${encodeURIComponent(document.getElementById('editMovId').value)}`, {
        method: 'PUT',
        body: JSON.stringify({
          dataMovimentacao: document.getElementById('editMovData').value,
          valor: document.getElementById('editMovValor').value,
          descricao: document.getElementById('editMovDesc').value,
        }),
      });
      document.getElementById('dlgEditarMovBanco')?.close();
      await carregarTudo();
    } catch (e) {
      st.textContent = e.message;
    }
  });

  ativarAba('saldos');
  carregarTudo().catch(console.error);
})();
