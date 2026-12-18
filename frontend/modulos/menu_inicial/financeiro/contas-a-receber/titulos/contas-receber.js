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

  let bancosAtivos = [];
  let contaAtual = null;
  let operacaoEmAndamento = false;

  // Estado de idempotência do diálogo de recebimento
  let recOperacaoId = null;
  let recPayloadTravado = null;
  let recContaId = null;
  let recParcelaId = null;
  let recSaldoParcelaCentavos = 0;

  // Estado de idempotência do diálogo de estorno
  let estOperacaoId = null;
  let estPayloadTravado = null;
  let estContaId = null;
  let estRecebimentoId = null;

  // Estado do diálogo de cancelamento (Fase 4)
  let cancEmAndamento = false;
  let cancContaId = null;
  let cancResultadoIncerto = false;

  function paraCentavos(valorStr) {
    const n = Number(String(valorStr || '0').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  }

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

  function statusMsg(msg, erro = false, targetId = 'statusContasReceber') {
    const p = el(targetId);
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

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let resp;
    try {
      resp = await fetch(url, { ...opts, headers, signal: controller.signal });
    } catch (err) {
      const e = new Error(err?.name === 'AbortError'
        ? 'Tempo limite excedido ao comunicar com o servidor.'
        : 'Falha de conexão com o servidor.');
      e.ehErroRede = true;
      throw e;
    } finally {
      clearTimeout(timer);
    }

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ok === false) {
      if (resp.status === 401) window.location.replace('/login.html');
      const e = new Error(data.error || `Erro HTTP ${resp.status}`);
      e.status = resp.status;
      throw e;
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

  function popularSelectBancos() {
    const sel = el('recBanco');
    if (!sel) return;
    sel.replaceChildren();
    const opt0 = document.createElement('option');
    opt0.value = '';
    opt0.textContent = 'Não vinculada';
    sel.appendChild(opt0);
    for (const b of bancosAtivos) {
      const opt = document.createElement('option');
      opt.value = b.id;
      const nome = b.nomeIdentificacao || b.nomeBanco || b.id;
      const agConta = [b.agencia ? `Ag ${b.agencia}` : '', b.conta ? `Cc ${b.conta}` : ''].filter(Boolean).join(' / ');
      opt.textContent = agConta ? `${nome} (${agConta})` : nome;
      sel.appendChild(opt);
    }
  }

  async function carregarBancos() {
    try {
      const r = await api('/api/cadastros/bancos');
      bancosAtivos = (r.bancos || []).filter((b) => b && b.ativa === true);
    } catch {
      bancosAtivos = [];
    }
    popularSelectBancos();
  }

  function atualizarPreviaRecebimento() {
    const jurosC = paraCentavos(el('recJuros').value);
    const multaC = paraCentavos(el('recMulta').value);
    const descontoC = paraCentavos(el('recDesconto').value);
    const valorC = paraCentavos(el('recValor').value);
    const saldoComEncargos = Math.max(0, recSaldoParcelaCentavos + jurosC + multaC - descontoC);
    el('recSaldoAtual').textContent = fmt(recSaldoParcelaCentavos);
    el('recPreviaSaldo').textContent = fmt(saldoComEncargos);
    el('recPreviaValor').textContent = fmt(valorC);
  }

  function abrirDialogRecebimento(conta, parcela) {
    if (operacaoEmAndamento) return;
    recOperacaoId = crypto.randomUUID();
    recPayloadTravado = null;
    recContaId = conta.id;
    recParcelaId = parcela.id;
    recSaldoParcelaCentavos = Number(parcela.saldo_centavos || 0);

    el('recResumo').textContent = `${conta.numero} — ${conta.sacado} | Parcela ${parcela.numero}/${parcela.total_parcelas} (Venc.: ${formatarDataBr(parcela.vencimento)})`;
    el('recValor').value = (recSaldoParcelaCentavos / 100).toFixed(2);
    el('recData').value = hoje;
    el('recJuros').value = '0.00';
    el('recMulta').value = '0.00';
    el('recDesconto').value = '0.00';
    el('recForma').value = 'PIX';
    popularSelectBancos();
    el('recBanco').value = '';
    el('recDocumento').value = '';
    el('recObservacoes').value = '';
    statusMsg('', false, 'statusDialogRec');
    atualizarPreviaRecebimento();
    el('dialogRecebimento').showModal();
  }

  function abrirDialogEstorno(conta, recebimento) {
    if (operacaoEmAndamento) return;
    estOperacaoId = crypto.randomUUID();
    estPayloadTravado = null;
    estContaId = conta.id;
    estRecebimentoId = recebimento.id;

    el('estResumo').textContent = `${conta.numero} — Parcela ${recebimento.parcela_numero} | Recebimento de ${fmt(recebimento.valor_centavos)} em ${formatarDataBr(recebimento.data_recebimento)} (${recebimento.forma_pagamento})`;
    el('estJustificativa').value = '';
    statusMsg('', false, 'statusDialogEst');
    el('dialogEstorno').showModal();
  }

  async function reconsultarTituloAposFalhaRede(contaId, statusTargetId, acaoTexto) {
    try {
      await abrirDetalhes(contaId);
      await carregarLista();
      statusMsg(
        `Falha de comunicação ao ${acaoTexto}. O título foi reconsultado no servidor; confira o estado atual antes de tentar novamente.`,
        true,
        statusTargetId
      );
    } catch {
      statusMsg(
        `Falha de comunicação ao ${acaoTexto}. Não foi possível confirmar o estado no servidor; você pode tentar novamente com segurança usando a mesma operação.`,
        true,
        statusTargetId
      );
    }
  }

  async function carregarLista() {
    statusMsg('Carregando títulos...');
    const params = new URLSearchParams();
    const titulo = el('filtroTitulo')?.value.trim() || '';
    const busca = el('filtroBusca').value.trim();
    const status = el('filtroStatus').value;
    const origem = el('filtroOrigem')?.value || '';
    const di = el('filtroDataInicial').value;
    const df = el('filtroDataFinal').value;
    if (titulo) params.set('titulo', titulo);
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
    const parcelas = Array.isArray(data.parcelas) ? data.parcelas : [];
    if (!parcelas.length) {
      preencherLinhaVazia(tbody, 10, 'Nenhum título encontrado para os filtros informados.');
      statusMsg('');
      return;
    }

    const linhas = parcelas.map((p) => {
      const tr = document.createElement('tr');
      const tdAcao = document.createElement('td');
      const btnVer = document.createElement('button');
      btnVer.type = 'button';
      btnVer.className = 'sec btn-ver';
      btnVer.textContent = 'Detalhes';
      btnVer.addEventListener('click', () => {
        abrirDetalhes(p.conta_id).catch((err) => statusMsg(err.message, true));
      });
      tdAcao.appendChild(btnVer);

      tr.append(
        criarCelula(p.conta_numero),
        criarCelula(`${p.numero}/${p.total_parcelas}`),
        criarCelula(p.sacado),
        criarCelula(p.descricao),
        criarCelula(formatarDataBr(p.vencimento)),
        criarCelula(fmt(p.valor_devido_centavos ?? p.valor_original_centavos)),
        criarCelula(fmt(p.recebido_centavos)),
        criarCelula(fmt(p.saldo_centavos)),
        criarCelulaBadge(p.status_exibicao || p.status),
        tdAcao
      );
      return tr;
    });
    tbody.replaceChildren(...linhas);
    statusMsg('');
  }

  function ativarAbaCR(aba) {
    const mapa = {
      lista: { sec: el('painelListaCR'), btn: el('tabBtnCRLista') },
      novo: { sec: el('painelNovoCR'), btn: el('tabBtnCRNovo') },
      detalhe: { sec: el('painelDetalheCR'), btn: el('tabBtnCRDetalhe') },
    };
    for (const [chave, obj] of Object.entries(mapa)) {
      const ativo = chave === aba;
      if (obj.sec) obj.sec.hidden = !ativo;
      if (obj.btn) obj.btn.classList.toggle('sec', !ativo);
    }
  }

  el('tabBtnCRLista')?.addEventListener('click', () => ativarAbaCR('lista'));
  el('tabBtnCRNovo')?.addEventListener('click', () => ativarAbaCR('novo'));
  el('tabBtnCRDetalhe')?.addEventListener('click', () => {
    if (contaAtual) ativarAbaCR('detalhe');
  });

  async function abrirDetalhes(id) {
    statusMsg('Carregando detalhes do título...');
    const { conta } = await api(`/api/financeiro/contas-receber/${encodeURIComponent(id)}`);
    contaAtual = conta;
    if (el('tabBtnCRDetalhe')) el('tabBtnCRDetalhe').hidden = false;
    ativarAbaCR('detalhe');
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

    const boxCanc = el('boxDetCancelamento');
    if (boxCanc) {
      const temJust = conta.status === 'CANCELADO' && Boolean(conta.cancelamento_justificativa);
      boxCanc.hidden = !temJust;
      el('detJustificativaCancelamento').textContent = temJust ? conta.cancelamento_justificativa : '—';
    }

    const btnCancelar = el('btnCancelarTituloCR');
    if (btnCancelar) {
      btnCancelar.hidden = !(conta.status !== 'CANCELADO' && temPermissao('financeiro.contas_receber.cancelar'));
    }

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
          btnBaixar.addEventListener('click', () => abrirDialogRecebimento(conta, p));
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
          btnEst.addEventListener('click', () => abrirDialogEstorno(conta, r));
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

  for (const idCampo of ['recValor', 'recJuros', 'recMulta', 'recDesconto']) {
    el(idCampo)?.addEventListener('input', atualizarPreviaRecebimento);
  }

  el('btnFecharDialogRec')?.addEventListener('click', () => {
    if (operacaoEmAndamento) return;
    recOperacaoId = null;
    recPayloadTravado = null;
    el('dialogRecebimento').close();
  });

  el('btnConfirmarRecebimento')?.addEventListener('click', async () => {
    if (operacaoEmAndamento || !recContaId || !recParcelaId || !recOperacaoId) return;

    const payload = recPayloadTravado || {
      operacaoId: recOperacaoId,
      valorCentavos: paraCentavos(el('recValor').value),
      jurosCentavos: paraCentavos(el('recJuros').value),
      multaCentavos: paraCentavos(el('recMulta').value),
      descontoCentavos: paraCentavos(el('recDesconto').value),
      formaPagamento: el('recForma').value,
      dataRecebimento: el('recData').value,
      contaBancariaId: el('recBanco').value || null,
      documento: el('recDocumento').value.trim() || null,
      observacoes: el('recObservacoes').value.trim() || null,
    };

    if (!payload.valorCentavos || payload.valorCentavos <= 0) {
      statusMsg('Informe um valor recebido positivo.', true, 'statusDialogRec');
      return;
    }
    if (!payload.dataRecebimento) {
      statusMsg('Informe a data efetiva do recebimento.', true, 'statusDialogRec');
      return;
    }

    operacaoEmAndamento = true;
    const btn = el('btnConfirmarRecebimento');
    btn.disabled = true;
    statusMsg('Registrando recebimento...', false, 'statusDialogRec');

    try {
      const res = await api(
        `/api/financeiro/contas-receber/${encodeURIComponent(recContaId)}/parcelas/${encodeURIComponent(recParcelaId)}/receber`,
        { method: 'POST', body: JSON.stringify(payload) }
      );
      const contaIdConcluida = recContaId;
      recOperacaoId = null;
      recPayloadTravado = null;
      el('dialogRecebimento').close();
      await abrirDetalhes(contaIdConcluida);
      await carregarLista();
      statusMsg(
        res.repetida || res.repetido
          ? 'Recebimento já havia sido registrado anteriormente.'
          : 'Recebimento registrado com sucesso.'
      );
    } catch (err) {
      if (err.ehErroRede) {
        recPayloadTravado = payload;
        await reconsultarTituloAposFalhaRede(recContaId, 'statusDialogRec', 'registrar recebimento');
      } else {
        statusMsg(err.message, true, 'statusDialogRec');
      }
    } finally {
      operacaoEmAndamento = false;
      btn.disabled = false;
    }
  });

  el('btnFecharDialogEst')?.addEventListener('click', () => {
    if (operacaoEmAndamento) return;
    estOperacaoId = null;
    estPayloadTravado = null;
    el('dialogEstorno').close();
  });

  el('btnConfirmarEstorno')?.addEventListener('click', async () => {
    if (operacaoEmAndamento || !estContaId || !estRecebimentoId || !estOperacaoId) return;
    const justificativa = String(el('estJustificativa').value || '').trim();
    if (!justificativa) {
      statusMsg('Informe a justificativa do estorno.', true, 'statusDialogEst');
      return;
    }
    const payload = estPayloadTravado || { operacaoId: estOperacaoId, justificativa };

    operacaoEmAndamento = true;
    const btn = el('btnConfirmarEstorno');
    btn.disabled = true;
    statusMsg('Registrando estorno...', false, 'statusDialogEst');

    try {
      const res = await api(
        `/api/financeiro/contas-receber/${encodeURIComponent(estContaId)}/recebimentos/${encodeURIComponent(estRecebimentoId)}/estorno`,
        { method: 'POST', body: JSON.stringify(payload) }
      );
      const contaIdConcluida = estContaId;
      estOperacaoId = null;
      estPayloadTravado = null;
      el('dialogEstorno').close();
      await abrirDetalhes(contaIdConcluida);
      await carregarLista();
      statusMsg(
        res.repetida || res.repetido
          ? 'Estorno já havia sido registrado anteriormente.'
          : 'Recebimento estornado com sucesso.'
      );
    } catch (err) {
      if (err.ehErroRede) {
        estPayloadTravado = payload;
        await reconsultarTituloAposFalhaRede(estContaId, 'statusDialogEst', 'estornar recebimento');
      } else {
        statusMsg(err.message, true, 'statusDialogEst');
      }
    } finally {
      operacaoEmAndamento = false;
      btn.disabled = false;
    }
  });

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

  ['filtroStatus', 'filtroOrigem', 'filtroDataInicial', 'filtroDataFinal'].forEach((id) => {
    el(id)?.addEventListener('change', () => {
      carregarLista().catch((err) => statusMsg(err.message, true));
    });
  });
  ['filtroTitulo', 'filtroBusca'].forEach((id) => {
    el(id)?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        carregarLista().catch((err) => statusMsg(err.message, true));
      }
    });
  });

  el('btnLimparFiltros')?.addEventListener('click', () => {
    if (el('filtroTitulo')) el('filtroTitulo').value = '';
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
    if (el('tabBtnCRDetalhe')) el('tabBtnCRDetalhe').hidden = true;
    ativarAbaCR('lista');
  });

  function abrirDialogCancelarCR(conta) {
    if (!conta || cancEmAndamento || operacaoEmAndamento || conta.status === 'CANCELADO') return;
    cancContaId = conta.id;
    cancResultadoIncerto = false;

    el('cancResumo').textContent = `${conta.numero || ''} — ${conta.descricao || ''}`;
    el('cancNumero').textContent = conta.numero || '—';
    el('cancSacado').textContent = conta.sacado || '—';
    el('cancStatus').textContent = conta.status_exibicao || conta.status || '—';
    const origemDetalhe = conta.pedido_venda_id
      ? `${conta.origem || 'PEDIDO_VENDA'} (Pedido ${String(conta.pedido_venda_id).slice(0, 8)})`
      : (conta.pix_descricao ? `${conta.origem || 'COBRANCA_PIX'} (${conta.pix_descricao})` : (conta.origem || '—'));
    el('cancOrigem').textContent = origemDetalhe;
    el('cancValorOriginal').textContent = fmt(conta.valor_original_centavos);
    el('cancValorRecebido').textContent = fmt(conta.recebido_centavos);
    el('cancSaldo').textContent = fmt(conta.saldo_centavos);

    const boxAlertas = el('cancAlertas');
    boxAlertas.replaceChildren();
    const adicionarAlerta = (msg) => {
      const div = document.createElement('div');
      div.className = 'alerta-restricao';
      div.textContent = msg;
      boxAlertas.appendChild(div);
    };
    if (Number(conta.recebido_centavos || 0) > 0) {
      adicionarAlerta('Este título possui recebimentos registrados. Para cancelar, é necessário realizar previamente o estorno dos recebimentos.');
    }
    if (conta.pedido_venda_id || String(conta.origem || '').toUpperCase() === 'PEDIDO_VENDA') {
      adicionarAlerta('Este título está vinculado a um pedido faturado e não pode ser cancelado diretamente.');
    }

    el('cancJustificativa').value = '';
    el('cancConfirmarCiencia').checked = false;
    el('btnReconsultarCancelamentoCR').hidden = true;
    el('btnConfirmarCancelamentoCR').disabled = false;
    statusMsg('', false, 'statusDialogCancCR');
    el('dialogCancelarCR').showModal();
  }

  async function tratarReconsultaCancelamento(contaId, justificativaPreservada) {
    try {
      await abrirDetalhes(contaId);
      await carregarLista();
      if (contaAtual && contaAtual.status === 'CANCELADO') {
        cancResultadoIncerto = false;
        cancContaId = null;
        el('btnReconsultarCancelamentoCR').hidden = true;
        el('dialogCancelarCR').close();
        const just = contaAtual.cancelamento_justificativa || justificativaPreservada;
        statusMsg(`Cancelamento concluído no servidor. Justificativa registrada: ${just}`);
      } else {
        cancResultadoIncerto = false;
        el('btnReconsultarCancelamentoCR').hidden = true;
        statusMsg(
          'Falha de comunicação: o título ainda não consta como cancelado no servidor. Você pode tentar novamente.',
          true,
          'statusDialogCancCR'
        );
      }
    } catch {
      cancResultadoIncerto = true;
      el('btnReconsultarCancelamentoCR').hidden = false;
      statusMsg(
        'Falha de comunicação e não foi possível confirmar o resultado no servidor. Clique em "Reconsultar título" antes de tentar novamente.',
        true,
        'statusDialogCancCR'
      );
    }
  }

  el('btnCancelarTituloCR')?.addEventListener('click', () => {
    if (contaAtual) abrirDialogCancelarCR(contaAtual);
  });

  el('dialogCancelarCR')?.addEventListener('cancel', (ev) => {
    if (cancEmAndamento) {
      ev.preventDefault();
      return;
    }
    cancContaId = null;
    cancResultadoIncerto = false;
  });

  el('btnFecharDialogCancCR')?.addEventListener('click', () => {
    if (cancEmAndamento) return;
    cancContaId = null;
    cancResultadoIncerto = false;
    el('dialogCancelarCR').close();
  });

  el('btnReconsultarCancelamentoCR')?.addEventListener('click', async () => {
    if (cancEmAndamento || !cancContaId) return;
    const btnRecons = el('btnReconsultarCancelamentoCR');
    btnRecons.disabled = true;
    statusMsg('Reconsultando título no servidor...', false, 'statusDialogCancCR');
    try {
      await tratarReconsultaCancelamento(cancContaId, String(el('cancJustificativa').value || '').trim());
    } finally {
      btnRecons.disabled = false;
    }
  });

  el('btnConfirmarCancelamentoCR')?.addEventListener('click', async () => {
    if (cancEmAndamento || !cancContaId) return;
    if (cancResultadoIncerto) {
      statusMsg(
        'O resultado anterior ainda está incerto. Clique em "Reconsultar título" antes de enviar uma nova tentativa.',
        true,
        'statusDialogCancCR'
      );
      return;
    }

    const justificativa = String(el('cancJustificativa').value || '').trim();
    if (justificativa.length < 5) {
      statusMsg('Informe uma justificativa com pelo menos 5 caracteres.', true, 'statusDialogCancCR');
      return;
    }
    if (justificativa.length > 1000) {
      statusMsg('A justificativa deve ter no máximo 1000 caracteres.', true, 'statusDialogCancCR');
      return;
    }
    if (!el('cancConfirmarCiencia').checked) {
      statusMsg('Confirme a ciência sobre a irreversibilidade do cancelamento.', true, 'statusDialogCancCR');
      return;
    }

    cancEmAndamento = true;
    const btn = el('btnConfirmarCancelamentoCR');
    btn.disabled = true;
    statusMsg('Cancelando título...', false, 'statusDialogCancCR');

    try {
      await api(`/api/financeiro/contas-receber/${encodeURIComponent(cancContaId)}/cancelar`, {
        method: 'POST',
        body: JSON.stringify({ justificativa }),
      });
      const contaIdConcluida = cancContaId;
      cancContaId = null;
      cancResultadoIncerto = false;
      el('dialogCancelarCR').close();
      await abrirDetalhes(contaIdConcluida);
      await carregarLista();
      statusMsg('Título cancelado com sucesso.');
    } catch (err) {
      if (err.ehErroRede) {
        await tratarReconsultaCancelamento(cancContaId, justificativa);
      } else {
        statusMsg(err.message, true, 'statusDialogCancCR');
      }
    } finally {
      cancEmAndamento = false;
      btn.disabled = false;
    }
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

  carregarBancos()
    .then(carregarLista)
    .catch((err) => statusMsg(err.message, true));
})();
