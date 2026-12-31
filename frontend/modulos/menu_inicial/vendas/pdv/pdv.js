(function () {
  const el = (id) => document.getElementById(id);

  let clientes = [];
  let produtos = [];
  let condicoes = [];
  let depositos = [];
  let bancos = [];
  let precosTabelados = new Map();
  let carrinho = [];
  let pdvOperacaoId = crypto.randomUUID();
  let emAndamento = false;
  let operadorAtual = null;
  let operadorToken = '';
  let caixaAtualPdv = null;
  let chavesPix = [];
  let proximoCodigoPdv = 'PDV000001';

  function getSessaoToken() {
    try { return sessionStorage.getItem('api_banco_sessao_token') || ''; } catch { return ''; }
  }

  async function api(path, options = {}) {
    const token = getSessaoToken();
    if (!token) {
      window.location.replace(window.location.pathname.toLowerCase() === '/pdv.html' ? '/login.html?next=/pdv.html' : '/login.html');
      throw new Error('Sessão expirada.');
    }
    const headers = { 'Content-Type': 'application/json', 'x-session-token': token, ...(options.headers || {}) };
    const resp = await fetch(path, { ...options, headers });
    if (resp.status === 401 && !options.ignorar401) {
      try { sessionStorage.removeItem('api_banco_sessao_token'); } catch { }
      window.location.replace(window.location.pathname.toLowerCase() === '/pdv.html' ? '/login.html?next=/pdv.html' : '/login.html');
      throw new Error('Sessão expirada.');
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.mensagem || data.error || `Erro HTTP ${resp.status}`);
    return data;
  }

  function moeda(centavos) {
    return (Number(centavos || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function paraCentavos(valorStr) {
    const n = Number(String(valorStr || '0').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
  }

  function setStatus(msg, erro = false) {
    const s = el('statusPdv');
    if (!s) return;
    s.textContent = msg || '';
    s.classList.toggle('status-erro', Boolean(erro));
  }

  function preencherSelect(select, lista, textoFn, placeholder) {
    select.replaceChildren();
    if (placeholder) {
      const opt0 = document.createElement('option');
      opt0.value = '';
      opt0.textContent = placeholder;
      select.appendChild(opt0);
    }
    for (const item of lista) {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = textoFn(item);
      select.appendChild(opt);
    }
  }

  function recalcularTotais() {
    let subtotalBruto = 0;
    let descontosItens = 0;
    for (const it of carrinho) {
      const bruto = Math.round(it.quantidade * it.valorUnitarioCentavos);
      const descItem = Math.min(bruto, Math.max(0, Number(it.descontoCentavos || 0)));
      it.totalCentavos = Math.max(0, bruto - descItem);
      subtotalBruto += bruto;
      descontosItens += descItem;
    }
    const descGeral = paraCentavos(el('pdvDescontoGeral').value);
    const totalDescontos = descontosItens + descGeral;
    const total = Math.max(0, subtotalBruto - totalDescontos);
    el('pdvSubtotalTexto').textContent = moeda(subtotalBruto);
    el('pdvDescontoTexto').textContent = moeda(totalDescontos);
    el('pdvTotalTexto').textContent = moeda(total);
    atualizarTrocoPdv(total);
    atualizarPagamentoMistoPdv(total);
  }

  function atualizarPagamentoMistoPdv(totalVendaCentavos = null) {
    const misto = Boolean(el('pdvPagamentoMisto')?.checked);
    const box = el('boxPdvPagamentoMisto');
    if (box) box.hidden = !misto;
    if (!misto) return;
    const total = totalVendaCentavos !== null
      ? Number(totalVendaCentavos)
      : paraCentavos(String(el('pdvTotalTexto')?.textContent || '0').replace(/[^\d,]/g, ''));
    const v1 = paraCentavos(el('pdvValorForma1')?.value || '0');
    const restante = total - v1;
    const el2 = el('pdvValorForma2Texto');
    if (el2) {
      if (v1 <= 0 || restante <= 0) {
        el2.value = restante < 0 ? `Excede ${moeda(Math.abs(restante))}` : 'R$ 0,00';
        el2.style.color = '#f87171';
      } else {
        el2.value = moeda(restante);
        el2.style.color = '#38bdf8';
      }
    }
  }

  function atualizarTrocoPdv(totalVendaCentavos = null) {
    const trocoEl = el('pdvTrocoTexto');
    const recEl = el('pdvValorRecebido');
    if (!trocoEl || !recEl) return;
    const total = totalVendaCentavos !== null
      ? Number(totalVendaCentavos)
      : paraCentavos(String(el('pdvTotalTexto')?.textContent || '0').replace(/[^\d,]/g, ''));
    const raw = String(recEl.value || '').trim();
    if (!raw) {
      trocoEl.value = 'R$ 0,00';
      trocoEl.style.color = '#34d399';
      return;
    }
    const recebido = paraCentavos(raw);
    const dif = recebido - total;
    if (dif < 0) {
      trocoEl.value = `Falta ${moeda(Math.abs(dif))}`;
      trocoEl.style.color = '#f87171';
    } else {
      trocoEl.value = moeda(dif);
      trocoEl.style.color = '#34d399';
    }
  }

  function renderCarrinho() {
    const tb = el('tbodyPdvItens');
    tb.replaceChildren();
    if (!carrinho.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.textContent = 'Nenhum item adicionado ao PDV. Selecione ou bipe um produto acima.';
      tr.appendChild(td);
      tb.appendChild(tr);
      recalcularTotais();
      return;
    }

    carrinho.forEach((it, idx) => {
      const prod = produtos.find((p) => p.id === it.produtoId);
      const saldo = Number(prod?.estoqueAtual ?? 0);
      const tr = document.createElement('tr');

      const tdNome = document.createElement('td');
      tdNome.textContent = `${it.codigo || ''} - ${it.nome} (${it.unidade})`;

      const tdEst = document.createElement('td');
      tdEst.textContent = `${Number.isInteger(saldo) ? saldo : saldo.toFixed(2)} ${it.unidade}`;
      tdEst.style.color = saldo >= it.quantidade && saldo > 0 ? '#34d399' : '#f87171';
      tdEst.style.fontWeight = '600';

      const tdQtd = document.createElement('td');
      tdQtd.textContent = `${Number.isInteger(it.quantidade) ? it.quantidade : it.quantidade.toFixed(2)} ${it.unidade}`;

      const tdUnit = document.createElement('td');
      tdUnit.textContent = moeda(it.valorUnitarioCentavos);

      const tdDesc = document.createElement('td');
      tdDesc.textContent = moeda(it.descontoCentavos);

      const tdTot = document.createElement('td');
      tdTot.textContent = moeda(Math.max(0, Math.round(it.quantidade * it.valorUnitarioCentavos) - it.descontoCentavos));

      const tdAc = document.createElement('td');
      tdAc.className = 'sem-impressao';
      const btnRem = document.createElement('button');
      btnRem.type = 'button';
      btnRem.className = 'danger';
      btnRem.textContent = 'Remover';
      btnRem.addEventListener('click', () => {
        confirmarAcaoPdv({
          titulo: 'Remover item da venda',
          mensagem: `Tem certeza que deseja remover "${it.codigo} - ${it.nome}" (${it.quantidade} ${it.unidade}) da venda?`,
          labelConfirmar: 'Sim, remover',
          aoConfirmar: () => {
            carrinho.splice(idx, 1);
            renderCarrinho();
          },
        });
      });
      tdAc.appendChild(btnRem);

      tr.append(tdNome, tdEst, tdQtd, tdUnit, tdDesc, tdTot, tdAc);
      tb.appendChild(tr);
    });
    recalcularTotais();
  }

  async function atualizarEstoquePreview() {
    const campo = el('pdvEstoquePreview');
    const campoPreco = el('pdvPrecoPreview');
    const campoTotItem = el('pdvTotalItemPreview');
    const prodId = el('pdvSelectProduto')?.value || '';
    const prod = produtos.find((p) => p.id === prodId);
    const campoValorPeso = el('pdvValorDesejadoRapido');
    if (!prod) {
      if (campo) { campo.value = '—'; campo.style.color = ''; }
      if (campoPreco) { campoPreco.value = '—'; campoPreco.style.color = ''; }
      if (campoTotItem) campoTotItem.value = '—';
      if (campoValorPeso) { campoValorPeso.disabled = true; campoValorPeso.value = ''; campoValorPeso.placeholder = 'Só p/ peso (KG/G)'; }
      return;
    }
    const qtd = Number(String(el('pdvQtdRapida')?.value || '1').replace(',', '.')) || 0;
    if (campoValorPeso) {
      const ehPeso = /^(KG|G|MG|TON)$/i.test(String(prod.unidadeMedida || '').trim());
      campoValorPeso.disabled = !ehPeso;
      if (!ehPeso) {
        campoValorPeso.value = '';
        campoValorPeso.placeholder = 'Só p/ peso (KG/G)';
      } else {
        campoValorPeso.placeholder = 'Ex: 10,00';
      }
    }
    if (campo) {
      const saldo = Number(prod.estoqueAtual ?? 0);
      const unid = prod.unidadeMedida || 'UN';
      campo.value = `${Number.isInteger(saldo) ? saldo : saldo.toFixed(3)} ${unid}`;
      campo.style.color = saldo >= qtd && saldo > 0 ? '#34d399' : '#f87171';
    }
    if (campoPreco) {
      let info = precosTabelados.get(prodId);
      if (!info) {
        try {
          const r = await api(`/api/cadastros/margens-lucro/${encodeURIComponent(prodId)}`);
          info = r.item;
          if (info) precosTabelados.set(prodId, info);
        } catch { info = null; }
      }
      if (el('pdvSelectProduto')?.value !== prodId) return;
      if (info && info.possuiMargem && info.precoVendaCentavos) {
        campoPreco.value = moeda(info.precoVendaCentavos);
        campoPreco.style.color = 'var(--accent)';
        if (campoTotItem) {
          const desc = paraCentavos(el('pdvDescRapido')?.value);
          const totItem = Math.max(0, Math.round(qtd * Number(info.precoVendaCentavos)) - desc);
          campoTotItem.value = qtd > 0 ? moeda(totItem) : '—';
        }
      } else {
        campoPreco.value = 'Sem preço';
        campoPreco.style.color = '#f87171';
        if (campoTotItem) campoTotItem.value = '—';
      }
    }
  }

  async function adicionarProdutoAoCarrinho(prodId, qtdInformada = 1, descontoCentavosInformado = 0) {
    if (!prodId) return;
    const prod = produtos.find((p) => p.id === prodId);
    if (!prod) return;
    let info = precosTabelados.get(prodId);
    if (!info) {
      try {
        const r = await api(`/api/cadastros/margens-lucro/${encodeURIComponent(prodId)}`);
        info = r.item;
        if (info) precosTabelados.set(prodId, info);
      } catch { info = null; }
    }
    if (!info || !info.possuiMargem || !info.precoVendaCentavos) {
      setStatus(`Produto "${prod.nome}" sem margem de lucro / preço tabelado cadastrado.`, true);
      return;
    }

    const existente = carrinho.find((x) => x.produtoId === prodId);
    const qtd = Number(qtdInformada);
    if (!Number.isFinite(qtd) || qtd <= 0) {
      setStatus('Informe uma quantidade válida maior que zero.', true);
      return;
    }
    const saldoDisponivel = Number(prod.estoqueAtual ?? 0);
    const novaQtdTotal = (existente ? Number(existente.quantidade || 0) : 0) + qtd;
    if (novaQtdTotal > saldoDisponivel) {
      const saldoTxt = Number.isInteger(saldoDisponivel) ? saldoDisponivel : saldoDisponivel.toFixed(2);
      const msg = `Estoque insuficiente para "${prod.nome}". Disponível: ${saldoTxt} ${prod.unidadeMedida || 'UN'}.`;
      setStatus(msg, true);
      mostrarAvisoModalPdv('Estoque insuficiente', msg);
      return;
    }
    const descCent = Math.max(0, Number(descontoCentavosInformado) || 0);
    if (existente) {
      existente.quantidade += qtd;
      existente.descontoCentavos += descCent;
    } else {
      carrinho.push({
        produtoId: prod.id,
        codigo: prod.codigo,
        nome: prod.nome,
        unidade: prod.unidadeMedida || 'UN',
        quantidade: qtd,
        valorUnitarioCentavos: Number(info.precoVendaCentavos),
        descontoCentavos: descCent,
        totalCentavos: Math.max(0, Math.round(qtd * Number(info.precoVendaCentavos)) - descCent),
      });
    }
    if (el('pdvBuscaProduto')) el('pdvBuscaProduto').value = '';
    if (el('pdvSelectProduto')) el('pdvSelectProduto').value = '';
    if (el('pdvQtdRapida')) el('pdvQtdRapida').value = '1';
    if (el('pdvValorDesejadoRapido')) el('pdvValorDesejadoRapido').value = '';
    if (el('pdvDescRapido')) el('pdvDescRapido').value = '0.00';
    setStatus('');
    renderCarrinho();
    atualizarEstoquePreview();
    el('pdvBuscaProduto')?.focus();
  }

  function obterCondicaoAVistaPadrao() {
    const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return (
      condicoes.find((x) => /\ba\s*vista\b/.test(norm(x.nome)))
      || condicoes.find((x) => norm(x.nome).includes('vista'))
      || condicoes.find((x) => Number(x.prazoInicialDias ?? x.prazo_inicial_dias ?? 0) === 0 && Number(x.quantidadeParcelas ?? x.quantidade_parcelas ?? 0) === 1)
      || condicoes[0]
    );
  }

  function limparVenda() {
    carrinho = [];
    pdvOperacaoId = crypto.randomUUID();
    if (el('pdvDescontoGeral')) el('pdvDescontoGeral').value = '0.00';
    if (el('pdvValorRecebido')) el('pdvValorRecebido').value = '';
    if (el('pdvTrocoTexto')) el('pdvTrocoTexto').value = 'R$ 0,00';
    if (el('pdvBuscaProduto')) el('pdvBuscaProduto').value = '';
    if (el('pdvSelectProduto')) el('pdvSelectProduto').value = '';
    if (el('pdvQtdRapida')) el('pdvQtdRapida').value = '1';
    if (el('pdvValorDesejadoRapido')) el('pdvValorDesejadoRapido').value = '';
    if (el('pdvDescRapido')) el('pdvDescRapido').value = '0.00';
    if (el('pdvIncluirCliente')) el('pdvIncluirCliente').checked = false;
    if (el('boxPdvCliente')) el('boxPdvCliente').hidden = true;
    if (el('pdvPagamentoMisto')) el('pdvPagamentoMisto').checked = false;
    if (el('pdvValorForma1')) el('pdvValorForma1').value = '';
    atualizarPagamentoMistoPdv(0);
    const condVista = obterCondicaoAVistaPadrao();
    if (condVista && el('pdvCondicaoId')) el('pdvCondicaoId').value = condVista.id;
    atualizarEstoquePreview();
    renderCarrinho();
    setStatus('');
  }

  async function carregarUltimasVendas() {
    const { pedidos } = await api('/api/vendas/pdv/ultimas?limite=25');
    const tb = el('tbodyPdvUltimas');
    if (!tb) return;
    tb.replaceChildren();
    if (!pedidos?.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.textContent = 'Nenhuma venda faturada encontrada.';
      tr.appendChild(td);
      tb.appendChild(tr);
      return;
    }
    for (const p of pedidos || []) {
      const tr = document.createElement('tr');
      const codPv = p.codigoFormatado || (p.codigo ? `PV${String(p.codigo).padStart(6, '0')}` : '—');
      [
        p.codigoPdvFormatado ? `${p.codigoPdvFormatado} (${codPv})` : codPv,
        p.clienteNome || '—',
        p.condicaoPagamentoNome || '—',
        moeda(p.valorTotalCentavos),
        p.criadoPorNome || '—',
        p.status,
      ].forEach((txt) => {
        const td = document.createElement('td');
        td.textContent = txt;
        tr.appendChild(td);
      });
      const tdAcao = document.createElement('td');
      tdAcao.style.display = 'flex';
      tdAcao.style.gap = '6px';
      const btnReimp = document.createElement('button');
      btnReimp.type = 'button';
      btnReimp.className = 'sec';
      btnReimp.style.width = 'auto';
      btnReimp.textContent = 'Reimprimir';
      btnReimp.addEventListener('click', () => reimprimirVendaPdv(p, btnReimp));
      const btnEst = document.createElement('button');
      btnEst.type = 'button';
      btnEst.className = 'danger';
      btnEst.style.width = 'auto';
      btnEst.textContent = 'Estornar';
      btnEst.addEventListener('click', () => estornarVendaModal(p, btnEst));
      tdAcao.append(btnReimp, btnEst);
      tr.appendChild(tdAcao);
      tb.appendChild(tr);
    }
  }

  async function reimprimirVendaPdv(pedidoResumo, btn) {
    const st = el('statusDlgEstornoPdv');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    if (btn) btn.disabled = true;
    const dlgEst = el('dlgEstornoVendasPdv');
    let estavaAberto = false;
    try {
      const { pedido } = await api(`/api/vendas/pedidos/${encodeURIComponent(pedidoResumo.id)}`);
      const cod = pedidoResumo.codigoPdvFormatado || pedido?.codigoFormatado || (pedidoResumo.codigo ? `PV${String(pedidoResumo.codigo).padStart(6, '0')}` : 'PDV');
      const obs = String(pedido?.observacoes || '');
      const semCli = obs.includes('[SEM_CLIENTE]');
      const sub = Number(pedido?.subtotalCentavos ?? pedidoResumo.valorTotalCentavos ?? 0);
      const desc = Number(pedido?.descontoCentavos ?? 0);
      const tot = Number(pedido?.valorTotalCentavos ?? pedidoResumo.valorTotalCentavos ?? 0);

      if (el('compPdvNumero')) el('compPdvNumero').textContent = cod;
      if (el('compPdvData')) el('compPdvData').textContent = new Date(pedido?.faturadoEm || pedido?.criadoEm || pedidoResumo.criadoEm).toLocaleString('pt-BR');
      if (el('compPdvOperador')) el('compPdvOperador').textContent = pedidoResumo.criadoPorNome || operadorAtual?.nomeExibicao || '—';
      if (el('compPdvCliente')) el('compPdvCliente').textContent = semCli ? 'Cliente não identificado' : (pedidoResumo.clienteNome || pedido?.clienteNome || '—');
      if (el('compPdvCondicao')) el('compPdvCondicao').textContent = pedidoResumo.condicaoPagamentoNome || pedido?.condicaoPagamentoNome || '—';
      if (el('compPdvForma')) el('compPdvForma').textContent = 'PDV';
      if (el('compPdvSubtotal')) el('compPdvSubtotal').textContent = moeda(sub);
      if (el('compPdvDesconto')) el('compPdvDesconto').textContent = moeda(desc);
      if (el('compPdvTotal')) el('compPdvTotal').textContent = moeda(tot);

      const tbItens = el('tbodyPdvItens');
      if (tbItens && Array.isArray(pedido?.itens) && pedido.itens.length) {
        tbItens.replaceChildren();
        for (const it of pedido.itens) {
          const tr = document.createElement('tr');
          const qtd = Number(it.quantidade || 0);
          const unit = Number(it.valorUnitarioCentavos || 0);
          const dsc = Number(it.descontoCentavos || 0);
          const totIt = Number(it.totalCentavos ?? Math.max(0, Math.round(qtd * unit) - dsc));
          [
            `${it.codigoProduto || ''} - ${it.nomeProduto || 'Produto'} (${it.unidadeMedida || 'UN'})`,
            '—',
            `${qtd} ${it.unidadeMedida || 'UN'}`,
            moeda(unit),
            moeda(dsc),
            moeda(totIt),
          ].forEach((txt) => {
            const td = document.createElement('td');
            td.textContent = txt;
            tr.appendChild(td);
          });
          const tdVazio = document.createElement('td');
          tdVazio.className = 'sem-impressao';
          tr.appendChild(tdVazio);
          tbItens.appendChild(tr);
        }
      }

      const nomeArquivo = `Comprovante_${cod}`;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(nomeArquivo).catch(() => {});
      }
      const tituloOriginal = document.title;
      document.title = nomeArquivo;
      estavaAberto = Boolean(dlgEst?.open);
      if (estavaAberto) dlgEst.close();
      try {
        window.print();
      } finally {
        document.title = tituloOriginal;
        renderCarrinho();
        if (estavaAberto && dlgEst && !dlgEst.open) dlgEst.showModal();
      }
    } catch (err) {
      if (estavaAberto && dlgEst && !dlgEst.open) dlgEst.showModal();
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function estornarVendaModal(pedido, btnEst) {
    const st = el('statusDlgEstornoPdv');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    const motivo = window.prompt(`Confirma o estorno da venda ${pedido.codigoFormatado} (${moeda(pedido.valorTotalCentavos)})?\nInforme o motivo do estorno:`, 'Estorno de venda no PDV');
    if (motivo === null) return;
    const justificativa = String(motivo || '').trim() || 'Estorno de venda no PDV';
    if (justificativa.length < 5) {
      if (st) { st.textContent = 'Informe uma justificativa com pelo menos 5 caracteres.'; st.classList.add('status-erro'); }
      return;
    }
    if (btnEst) btnEst.disabled = true;
    try {
      await api(`/api/vendas/pdv/estornar/${encodeURIComponent(pedido.id)}`, {
        method: 'POST',
        body: JSON.stringify({ justificativa, operadorToken }),
      });
      if (st) st.textContent = `Venda ${pedido.codigoFormatado} estornada com sucesso! Estoque e financeiro revertidos.`;
      setStatus(`Venda ${pedido.codigoFormatado} estornada.`);
      await Promise.all([
        carregarUltimasVendas().catch(() => {}),
        carregarEstadoCaixaPdv().catch(() => {}),
        api('/api/cadastros/produtos?status=ATIVO').then((p) => { produtos = p.produtos || []; atualizarEstoquePreview(); }).catch(() => {}),
      ]);
    } catch (err) {
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    } finally {
      if (btnEst) btnEst.disabled = false;
    }
  }

  async function abrirEstornoVendasPdv() {
    const senha = typeof window.pedirSenhaModal === 'function'
      ? await window.pedirSenhaModal({
          titulo: 'Estorno de Vendas (PDV)',
          descricao: 'Digite sua senha para acessar o histórico e estorno de vendas.',
          textoConfirmar: 'Entrar',
        })
      : window.prompt('Digite sua senha para acessar o estorno de vendas:');
    if (!senha) return;
    try {
      await api('/api/vendas/pdv/validar-estorno', {
        method: 'POST',
        body: JSON.stringify({ senhaConfirmacao: senha }),
      });
      const st = el('statusDlgEstornoPdv');
      if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
      await carregarUltimasVendas();
      el('dlgEstornoVendasPdv')?.showModal();
    } catch (err) {
      setStatus(err.message, true);
      mostrarAvisoModalPdv('Acesso ao Estorno', err.message);
    }
  }

  async function finalizarVenda() {
    if (emAndamento) return;
    if (!carrinho.length) { setStatus('Adicione ao menos um produto antes de finalizar.', true); return; }
    if (!operadorToken || !operadorAtual) {
      setStatus('Identifique o operador PDV antes de finalizar a venda.', true);
      abrirModalOperadorPdv(false);
      return;
    }
    if (!caixaAtualPdv) {
      const msg = 'É necessário abrir o caixa antes de finalizar vendas no PDV.';
      setStatus(msg, true);
      await abrirModalCaixaPdv();
      const stCx = el('statusDlgAbrirCaixaPdv');
      if (stCx) {
        stCx.textContent = msg;
        stCx.classList.add('status-erro');
      }
      return;
    }
    const incluirCliente = Boolean(el('pdvIncluirCliente')?.checked);
    const clienteId = incluirCliente ? el('pdvClienteId').value : '';
    const depositoId = el('pdvDepositoId').value;
    const condicaoPagamentoId = el('pdvCondicaoId').value;
    const receberAgora = Boolean(el('pdvReceberAgora')?.checked);
    const contaBancariaId = el('pdvContaBancariaId')?.value || '';
    const formaPagamento = el('pdvFormaPagamento')?.value || 'DINHEIRO';
    const pagamentoMisto = receberAgora && Boolean(el('pdvPagamentoMisto')?.checked);
    const formaPagamento2 = el('pdvFormaPagamento2')?.value || 'PIX';
    const contaBancariaId2 = el('pdvContaBancariaId2')?.value || '';

    if (incluirCliente && !clienteId) { setStatus('Selecione o cliente.', true); return; }
    if (!depositoId) { setStatus('Selecione o depósito para baixa de estoque.', true); return; }
    if (!condicaoPagamentoId) { setStatus('Selecione a condição de pagamento.', true); return; }
    if (receberAgora && !contaBancariaId) { setStatus('Selecione a conta bancária para recebimento no ato.', true); return; }

    const subtotalLiquido = carrinho.reduce((acc, it) => acc + Number(it.totalCentavos || 0), 0);
    const totalVendaCentavos = Math.max(0, subtotalLiquido - paraCentavos(el('pdvDescontoGeral')?.value));
    let pagamentosPayload = null;
    let valorPixConfirmar = totalVendaCentavos;
    let bancoPixConfirmar = contaBancariaId;

    if (pagamentoMisto) {
      const v1 = paraCentavos(el('pdvValorForma1')?.value || '0');
      const v2 = totalVendaCentavos - v1;
      if (v1 <= 0 || v2 <= 0) {
        setStatus('No pagamento misto, o valor da 1ª forma deve ser maior que zero e menor que o total da venda.', true);
        return;
      }
      if (!contaBancariaId2) {
        setStatus('Selecione a 2ª conta bancária para o pagamento misto.', true);
        return;
      }
      pagamentosPayload = [
        { formaPagamento, contaBancariaId, valorCentavos: v1 },
        { formaPagamento: formaPagamento2, contaBancariaId: contaBancariaId2, valorCentavos: v2 },
      ];
      if (formaPagamento2 === 'PIX' && formaPagamento !== 'PIX') {
        valorPixConfirmar = v2;
        bancoPixConfirmar = contaBancariaId2;
      } else if (formaPagamento === 'PIX') {
        valorPixConfirmar = v1;
        bancoPixConfirmar = contaBancariaId;
      }
    }

    const usaPix = receberAgora && (formaPagamento === 'PIX' || (pagamentoMisto && formaPagamento2 === 'PIX'));
    if (usaPix) {
      const chavePixId = el('pdvChavePixId')?.value || '';
      if (!chavePixId) {
        setStatus('Selecione a Chave Pix para recebimento via Pix.', true);
        return;
      }
      const cliObj = incluirCliente ? clientes.find((c) => c.id === clienteId) : null;
      const confirmadoPix = await abrirModalPixPdv({
        totalCentavos: valorPixConfirmar,
        clienteNome: cliObj?.nomeSistema || 'Cliente genérico',
        bancoId: bancoPixConfirmar,
        chavePixId,
      });
      if (!confirmadoPix) {
        setStatus('Recebimento Pix cancelado. A venda não foi finalizada.');
        return;
      }
    }

    emAndamento = true;
    const btn = el('btnFinalizarPdv');
    btn.disabled = true;
    setStatus('Finalizando venda e baixando estoque...');
    try {
      const res = await api('/api/vendas/pdv/finalizar', {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: pdvOperacaoId,
          operadorToken,
          clienteId,
          depositoId,
          condicaoPagamentoId,
          descontoCentavos: paraCentavos(el('pdvDescontoGeral').value),
          receberAgora,
          contaBancariaId,
          formaPagamento,
          ...(pagamentosPayload ? { pagamentos: pagamentosPayload } : {}),
          itens: carrinho.map((it) => ({
            produtoId: it.produtoId,
            quantidade: String(it.quantidade),
            valorUnitarioCentavos: it.valorUnitarioCentavos,
            descontoCentavos: it.descontoCentavos,
          })),
        }),
      });
      const pedCod = res.pedido?.codigoPdvFormatado || res.pedido?.codigoFormatado || '';
      const crNum = res.contaReceber?.numero || '';
      const recMsg = res.recebimentoRealizado ? ' Recebimento baixado no caixa!' : '';
      setStatus(`Venda ${pedCod} concluída com sucesso! Estoque baixado e título ${crNum} gerado.${recMsg}`);
      await Promise.all([
        carregarUltimasVendas().catch(() => {}),
        carregarEstadoCaixaPdv().catch(() => {}),
        api('/api/cadastros/produtos?status=ATIVO').then((p) => { produtos = p.produtos || []; }).catch(() => {}),
      ]);
      const imprimir = await confirmarImpressaoCupomPdv(pedCod);
      if (imprimir) imprimirComprovantePdv(pedCod);
      limparVenda();
      setStatus(`Venda ${pedCod} concluída com sucesso! Estoque baixado e título ${crNum} gerado.${recMsg}`);
    } catch (err) {
      setStatus(err.message, true);
    } finally {
      emAndamento = false;
      btn.disabled = false;
    }
  }

  function imprimirComprovantePdv(codigoVenda = '') {
    const cod = codigoVenda || proximoCodigoPdv || 'PDV';
    const incluirCliente = Boolean(el('pdvIncluirCliente')?.checked);
    const cliSel = el('pdvClienteId');
    const cliNome = incluirCliente && cliSel?.selectedOptions?.[0]
      ? cliSel.selectedOptions[0].textContent
      : 'Cliente não identificado';
    const condSel = el('pdvCondicaoId');
    const condNome = condSel?.selectedOptions?.[0]?.textContent || '—';
    const receberAgora = Boolean(el('pdvReceberAgora')?.checked);
    const formaSel = el('pdvFormaPagamento');
    const formaNome = receberAgora
      ? (formaSel?.selectedOptions?.[0]?.textContent || formaSel?.value || '—')
      : 'A Prazo';

    if (el('compPdvNumero')) el('compPdvNumero').textContent = cod;
    if (el('compPdvData')) el('compPdvData').textContent = new Date().toLocaleString('pt-BR');
    if (el('compPdvOperador')) el('compPdvOperador').textContent = operadorAtual?.nomeExibicao || '—';
    if (el('compPdvCliente')) el('compPdvCliente').textContent = cliNome;
    if (el('compPdvCondicao')) el('compPdvCondicao').textContent = condNome;
    if (el('compPdvForma')) el('compPdvForma').textContent = formaNome;
    if (el('compPdvSubtotal')) el('compPdvSubtotal').textContent = el('pdvSubtotalTexto')?.textContent || 'R$ 0,00';
    if (el('compPdvDesconto')) el('compPdvDesconto').textContent = el('pdvDescontoTexto')?.textContent || 'R$ 0,00';
    if (el('compPdvTotal')) el('compPdvTotal').textContent = el('pdvTotalTexto')?.textContent || 'R$ 0,00';

    const nomeArquivo = `Comprovante_${cod}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(nomeArquivo).catch(() => {});
    }
    const tituloOriginal = document.title;
    document.title = nomeArquivo;
    try {
      window.print();
    } finally {
      document.title = tituloOriginal;
    }
  }

  function confirmarImpressaoCupomPdv(codigoPedido) {
    return new Promise((resolve) => {
      const dlg = el('dlgConfirmarImpressaoPdv');
      const btnSim = el('btnSimImprimirPdv');
      const btnNao = el('btnNaoImprimirPdv');
      if (!dlg || !btnSim || !btnNao) { resolve(false); return; }
      const msg = el('msgConfirmarImpressaoPdv');
      if (msg) {
        msg.textContent = codigoPedido
          ? `Venda ${codigoPedido} concluída! Deseja imprimir o cupom agora?`
          : 'Deseja imprimir o cupom desta venda?';
      }
      const concluir = (resposta) => {
        btnSim.removeEventListener('click', onSim);
        btnNao.removeEventListener('click', onNao);
        dlg.removeEventListener('cancel', onCancel);
        if (dlg.open) dlg.close();
        resolve(resposta);
      };
      const onSim = () => concluir(true);
      const onNao = () => concluir(false);
      const onCancel = (e) => { e.preventDefault(); concluir(false); };
      btnSim.addEventListener('click', onSim);
      btnNao.addEventListener('click', onNao);
      dlg.addEventListener('cancel', onCancel);
      dlg.showModal();
      setTimeout(() => btnSim.focus(), 20);
    });
  }

  function confirmarHardRefreshPdv() {
    return new Promise((resolve) => {
      const dlg = el('dlgConfirmarHardRefreshPdv');
      const btnSim = el('btnSimHardRefreshPdv');
      const btnNao = el('btnNaoHardRefreshPdv');
      if (!dlg || !btnSim || !btnNao) {
        resolve(window.confirm('O PDV será fechado e recarregado. Deseja realmente executar o Hard Refresh?'));
        return;
      }
      const concluir = (resposta) => {
        btnSim.removeEventListener('click', onSim);
        btnNao.removeEventListener('click', onNao);
        dlg.removeEventListener('cancel', onCancel);
        if (dlg.open) dlg.close();
        resolve(resposta);
      };
      const onSim = () => concluir(true);
      const onNao = () => concluir(false);
      const onCancel = (e) => { e.preventDefault(); concluir(false); };
      btnSim.addEventListener('click', onSim);
      btnNao.addEventListener('click', onNao);
      dlg.addEventListener('cancel', onCancel);
      dlg.showModal();
      setTimeout(() => btnNao.focus(), 20);
    });
  }

  const btnHardPdv = el('botaoHardRefresh');
  if (btnHardPdv && !btnHardPdv.__hardRefreshBound) {
    btnHardPdv.__hardRefreshBound = true;
    btnHardPdv.addEventListener('click', async (ev) => {
      ev.preventDefault();
      if (operadorAtual) {
        const ok = await confirmarHardRefreshPdv();
        if (!ok) return;
      }
      try {
        if ('caches' in window) {
          const ks = await caches.keys();
          await Promise.all(ks.map((k) => caches.delete(k)));
        }
      } catch (_) {}
      const u = new URL(window.location.href);
      u.searchParams.set('_hr', Date.now().toString());
      window.location.replace(u.toString());
    });
  }

  function mostrarAvisoModalPdv(titulo, mensagem) {
    const dlg = el('dlgAvisoPdv');
    if (!dlg) return;
    if (el('tituloDlgAvisoPdv')) el('tituloDlgAvisoPdv').textContent = titulo || 'Aviso';
    if (el('msgDlgAvisoPdv')) el('msgDlgAvisoPdv').textContent = mensagem || '';
    if (!dlg.open) dlg.showModal();
    el('btnFecharAvisoPdv')?.focus();
  }

  function atualizarBadgeOperador() {
    const badge = el('pdvOperadorBadge');
    if (badge) {
      badge.textContent = operadorAtual
        ? `Operador: ${operadorAtual.nomeExibicao}`
        : 'Operador: Não identificado';
    }
    const btnLogout = el('btnLogoutOperadorPdv');
    if (btnLogout) btnLogout.hidden = !operadorAtual;
  }

  function ativarModoTelaCheiaPdv(tentarFullscreenNativo = false) {
    document.body.classList.add('pdv-fullscreen');
    if (tentarFullscreenNativo && !document.fullscreenElement && document.documentElement?.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  }

  function sairModoTelaCheiaPdv() {
    document.body.classList.remove('pdv-fullscreen');
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }

  function encerrarSessaoOperadorPdv() {
    operadorAtual = null;
    operadorToken = '';
    sairModoTelaCheiaPdv();
    window.location.replace('/menu.html');
  }

  function abrirModalOperadorPdv(permitirCancelar = false) {
    const dlg = el('dlgOperadorPdv');
    if (!dlg) return;
    el('pdvOpUsername').value = '';
    el('pdvOpPassword').value = '';
    const st = el('statusDlgOperadorPdv');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    const btnCanc = el('btnCancelarOperadorPdv');
    const btnVoltar = el('btnVoltarMenuPdv');
    if (btnCanc) btnCanc.hidden = !permitirCancelar;
    if (btnVoltar) btnVoltar.hidden = permitirCancelar;
    if (!dlg.open) dlg.showModal();
    el('pdvOpUsername').focus();
  }

  const dlgOp = el('dlgOperadorPdv');
  dlgOp?.addEventListener('cancel', (e) => {
    if (!operadorAtual) e.preventDefault();
  });
  dlgOp?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !operadorAtual) e.preventDefault();
  });
  dlgOp?.addEventListener('close', () => {
    if (!operadorAtual) {
      setTimeout(() => {
        if (!operadorAtual && !dlgOp.open) dlgOp.showModal();
      }, 0);
    }
  });
  function atualizarBadgeCaixaPdv() {
    const badge = el('pdvCaixaBadge');
    const btn = el('btnCaixaPdv');
    if (caixaAtualPdv) {
      if (badge) {
        badge.textContent = 'Caixa: Aberto';
        badge.style.color = '#34d399';
      }
      if (btn) btn.textContent = 'Fechar Caixa';
    } else {
      if (badge) {
        badge.textContent = 'Caixa: Fechado';
        badge.style.color = 'var(--muted)';
      }
      if (btn) btn.textContent = 'Abrir Caixa';
    }
  }

  let historicoCaixasPdv = [];

  function renderizarHistoricoCaixasPdv() {
    const tb = el('tbodyHistoricoCaixasPdv');
    if (!tb) return;
    tb.replaceChildren();
    if (!historicoCaixasPdv.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.textContent = 'Nenhum fechamento registrado.';
      tr.appendChild(td);
      tb.appendChild(tr);
      return;
    }
    for (const c of historicoCaixasPdv) {
      const tr = document.createElement('tr');
      const dif = Number(c.diferencaCentavos || 0);
      const dt = c.fechadoEm ? new Date(c.fechadoEm).toLocaleString('pt-BR') : '—';
      [
        dt,
        c.operadorNome || c.operadorUsername || '—',
        moeda(c.saldoEsperadoDinheiroCentavos),
        moeda(c.valorInformadoDinheiroCentavos),
        `${dif < 0 ? '-' : ''}${moeda(Math.abs(dif))}`,
      ].forEach((txt, idx) => {
        const td = document.createElement('td');
        td.textContent = txt;
        if (idx === 4) td.style.color = dif === 0 ? '#34d399' : (dif > 0 ? '#38bdf8' : '#f87171');
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    }
  }

  async function carregarEstadoCaixaPdv() {
    const r = await api('/api/vendas/pdv/caixa');
    caixaAtualPdv = r.caixaAtual || null;
    historicoCaixasPdv = Array.isArray(r.historico) ? r.historico : [];
    if (r.proximoCodigoPdv) proximoCodigoPdv = r.proximoCodigoPdv;
    atualizarBadgeCaixaPdv();
    renderizarHistoricoCaixasPdv();
    const numBadge = el('pdvNumeroVendaBadge');
    if (numBadge && r.proximoCodigoPdv) {
      numBadge.textContent = `Venda PDV: ${r.proximoCodigoPdv}`;
    }
    return caixaAtualPdv;
  }

  function renderizarQrPixPdv(cobranca) {
    const area = el('pdvPixQrArea');
    const visual = el('pdvPixQrVisual');
    const copiaEl = el('pdvPixCopiaCola');
    if (!area || !visual || !copiaEl) return;
    const fonte = String(cobranca?.pixCopiaECola || cobranca?.qrCodePix || '').trim();
    copiaEl.value = fonte;
    visual.replaceChildren();
    if (!fonte) {
      area.hidden = false;
      return;
    }
    if ((fonte.startsWith('data:image/') || /^https?:\/\//i.test(fonte)) && !fonte.startsWith('000201')) {
      const img = document.createElement('img');
      img.src = fonte;
      img.alt = 'QR Code Pix';
      img.style.maxWidth = '240px';
      img.style.borderRadius = '8px';
      visual.appendChild(img);
    } else if (typeof window.qrcode === 'function') {
      const qr = window.qrcode(0, 'M');
      qr.addData(fonte);
      qr.make();
      const qtd = qr.getModuleCount();
      const tam = 240;
      const esc = Math.max(2, Math.floor(tam / (qtd + 8)));
      const margem = Math.floor((tam - qtd * esc) / 2);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = tam;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, tam, tam);
      ctx.fillStyle = '#000000';
      for (let r = 0; r < qtd; r += 1) {
        for (let c = 0; c < qtd; c += 1) {
          if (qr.isDark(r, c)) ctx.fillRect(margem + c * esc, margem + r * esc, esc, esc);
        }
      }
      canvas.style.borderRadius = '8px';
      visual.appendChild(canvas);
    }
    area.hidden = false;
  }

  function abrirModalPixPdv({ totalCentavos, clienteNome, bancoId, chavePixId }) {
    return new Promise((resolve) => {
      const dlg = el('dlgPixPdv');
      const btnGerar = el('btnGerarQrPixPdv');
      const btnConfirmar = el('btnConfirmarPagPixPdv');
      const btnCancelar = el('btnCancelarPixPdv');
      const st = el('statusDlgPixPdv');
      if (!dlg || !btnGerar || !btnConfirmar || !btnCancelar) { resolve(true); return; }

      el('pdvPixValor').value = moeda(totalCentavos);
      el('pdvPixCobrarDe').value = clienteNome || 'Cliente genérico';
      el('pdvPixDescricao').value = `Venda por PDV número ${proximoCodigoPdv || 'PDV'}`;
      el('pdvPixQrArea').hidden = true;
      el('pdvPixQrVisual').replaceChildren();
      el('pdvPixCopiaCola').value = '';
      if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
      btnConfirmar.disabled = true;

      const limparEventos = () => {
        btnGerar.removeEventListener('click', onGerar);
        btnConfirmar.removeEventListener('click', onConfirmar);
        btnCancelar.removeEventListener('click', onCancelar);
        dlg.removeEventListener('cancel', onCancel);
      };
      const concluir = (ok) => {
        limparEventos();
        if (dlg.open) dlg.close();
        resolve(ok);
      };
      const onGerar = async () => {
        if (st) { st.textContent = 'Gerando QR Code Pix...'; st.classList.remove('status-erro'); }
        btnGerar.disabled = true;
        try {
          const r = await api('/api/vendas/pdv/pix/gerar', {
            method: 'POST',
            body: JSON.stringify({
              valor: (Number(totalCentavos || 0) / 100).toFixed(2),
              descricao: el('pdvPixDescricao').value.trim() || `Venda por PDV número ${proximoCodigoPdv}`,
              cobrarDe: el('pdvPixCobrarDe').value.trim() || 'Cliente genérico',
              bancoId,
              chavePixId,
            }),
          });
          renderizarQrPixPdv(r.cobranca);
          btnConfirmar.disabled = false;
          if (st) st.textContent = 'QR Code gerado! Aguarde o pagamento e clique em Confirmar Pagamento.';
        } catch (err) {
          if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
        } finally {
          btnGerar.disabled = false;
        }
      };
      const onConfirmar = () => concluir(true);
      const onCancelar = () => concluir(false);
      const onCancel = (e) => { e.preventDefault(); concluir(false); };

      btnGerar.addEventListener('click', onGerar);
      btnConfirmar.addEventListener('click', onConfirmar);
      btnCancelar.addEventListener('click', onCancelar);
      dlg.addEventListener('cancel', onCancel);
      dlg.showModal();
    });
  }

  function atualizarDiferencaFechamento() {
    const difEl = el('pdvDiferencaCaixa');
    if (!difEl || !caixaAtualPdv) return;
    const contado = paraCentavos(el('pdvValorContadoCaixa')?.value);
    const esperado = Number(caixaAtualPdv.saldoEsperadoDinheiroCentavos || 0);
    const dif = contado - esperado;
    difEl.textContent = `${dif < 0 ? '-' : ''}${moeda(Math.abs(dif))}`;
    difEl.style.color = dif === 0 ? '#34d399' : (dif > 0 ? '#38bdf8' : '#f87171');
  }

  async function abrirModalCaixaPdv() {
    await carregarEstadoCaixaPdv().catch(() => {});
    if (!caixaAtualPdv) {
      const st = el('statusDlgAbrirCaixaPdv');
      if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
      if (el('pdvValorAberturaCaixa')) el('pdvValorAberturaCaixa').value = '0.00';
      if (el('pdvObsAberturaCaixa')) el('pdvObsAberturaCaixa').value = '';
      el('dlgAbrirCaixaPdv')?.showModal();
      el('pdvValorAberturaCaixa')?.focus();
      return;
    }
    const st = el('statusDlgFecharCaixaPdv');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    if (el('fcTrocoInicial')) el('fcTrocoInicial').textContent = moeda(caixaAtualPdv.valorAberturaCentavos);
    if (el('fcVendasDinheiro')) el('fcVendasDinheiro').textContent = moeda(caixaAtualPdv.totalVendasDinheiroCentavos);
    if (el('fcVendasOutros')) el('fcVendasOutros').textContent = moeda(caixaAtualPdv.totalVendasOutrosCentavos);
    if (el('fcTotalVendas')) el('fcTotalVendas').textContent = moeda(caixaAtualPdv.totalVendasCentavos);
    if (el('fcSaldoEsperadoDinheiro')) el('fcSaldoEsperadoDinheiro').textContent = moeda(caixaAtualPdv.saldoEsperadoDinheiroCentavos);
    if (el('pdvValorContadoCaixa')) {
      el('pdvValorContadoCaixa').value = (Number(caixaAtualPdv.saldoEsperadoDinheiroCentavos || 0) / 100).toFixed(2);
    }
    if (el('pdvObsFechamentoCaixa')) el('pdvObsFechamentoCaixa').value = '';
    atualizarDiferencaFechamento();
    el('dlgFecharCaixaPdv')?.showModal();
    el('pdvValorContadoCaixa')?.focus();
  }

  el('btnCaixaPdv')?.addEventListener('click', abrirModalCaixaPdv);
  el('btnCancelarAbrirCaixaPdv')?.addEventListener('click', () => el('dlgAbrirCaixaPdv')?.close());
  el('btnCancelarFecharCaixaPdv')?.addEventListener('click', () => el('dlgFecharCaixaPdv')?.close());
  el('pdvValorContadoCaixa')?.addEventListener('input', atualizarDiferencaFechamento);

  el('formAbrirCaixaPdv')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const st = el('statusDlgAbrirCaixaPdv');
    const btn = el('btnConfirmarAbrirCaixaPdv');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    btn.disabled = true;
    try {
      const r = await api('/api/vendas/pdv/caixa/abrir', {
        method: 'POST',
        body: JSON.stringify({
          valorAberturaCentavos: paraCentavos(el('pdvValorAberturaCaixa')?.value),
          contaBancariaId: el('pdvContaBancariaId')?.value || null,
          observacoes: el('pdvObsAberturaCaixa')?.value || '',
          operadorToken,
        }),
      });
      caixaAtualPdv = r.caixa || null;
      atualizarBadgeCaixaPdv();
      el('dlgAbrirCaixaPdv')?.close();
      setStatus(`Caixa aberto com troco inicial de ${moeda(caixaAtualPdv?.valorAberturaCentavos)}.`);
    } catch (err) {
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    } finally {
      btn.disabled = false;
    }
  });

  el('formFecharCaixaPdv')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const st = el('statusDlgFecharCaixaPdv');
    const btn = el('btnConfirmarFecharCaixaPdv');
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    btn.disabled = true;
    try {
      const r = await api('/api/vendas/pdv/caixa/fechar', {
        method: 'POST',
        body: JSON.stringify({
          caixaId: caixaAtualPdv?.id,
          valorInformadoDinheiroCentavos: paraCentavos(el('pdvValorContadoCaixa')?.value),
          observacoes: el('pdvObsFechamentoCaixa')?.value || '',
          operadorToken,
        }),
      });
      const fechado = r.caixa;
      caixaAtualPdv = null;
      atualizarBadgeCaixaPdv();
      el('dlgFecharCaixaPdv')?.close();
      setStatus(`Caixa fechado! Saldo esperado em dinheiro: ${moeda(fechado?.saldoEsperadoDinheiroCentavos)} | Informado: ${moeda(fechado?.valorInformadoDinheiroCentavos)}.`);
    } catch (err) {
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    } finally {
      btn.disabled = false;
    }
  });

  function confirmarAcaoPdv({ titulo, mensagem, labelConfirmar = 'Confirmar', aoConfirmar }) {
    const dlg = el('dlgConfirmarRemoverItemPdv');
    const titEl = el('tituloConfirmarAcaoPdv');
    const msgEl = el('msgConfirmarRemoverItemPdv');
    const btnSim = el('btnSimRemoverItemPdv');
    const btnNao = el('btnNaoRemoverItemPdv');
    if (!dlg || typeof dlg.showModal !== 'function') {
      if (window.confirm(mensagem)) aoConfirmar?.();
      return;
    }
    if (titEl) titEl.textContent = titulo || 'Confirmar ação';
    if (msgEl) msgEl.textContent = mensagem || '';
    if (btnSim) btnSim.textContent = labelConfirmar;
    const fechar = () => { if (dlg.open) dlg.close(); };
    if (btnNao) btnNao.onclick = fechar;
    if (btnSim) {
      btnSim.onclick = () => {
        fechar();
        aoConfirmar?.();
      };
    }
    dlg.showModal();
  }

  function confirmarNovaVendaPdv() {
    confirmarAcaoPdv({
      titulo: 'Iniciar Nova Venda',
      mensagem: 'Tem certeza que deseja iniciar uma nova venda? Os itens e dados da venda atual serão limpos.',
      labelConfirmar: 'Sim, iniciar nova venda',
      aoConfirmar: () => {
        limparVenda();
        el('pdvBuscaProduto')?.focus();
      },
    });
  }

  function confirmarSairOperadorPdv() {
    confirmarAcaoPdv({
      titulo: 'Sair do Operador (PDV)',
      mensagem: 'Tem certeza que deseja sair do operador do PDV e voltar para o menu inicial?',
      labelConfirmar: 'Sim, sair do operador',
      aoConfirmar: encerrarSessaoOperadorPdv,
    });
  }

  el('btnEstornoVendasPdv')?.addEventListener('click', abrirEstornoVendasPdv);
  el('btnFecharEstornoVendasPdv')?.addEventListener('click', () => el('dlgEstornoVendasPdv')?.close());
  el('btnFecharAvisoPdv')?.addEventListener('click', () => el('dlgAvisoPdv')?.close());
  el('btnTrocarOperadorPdv')?.addEventListener('click', () => abrirModalOperadorPdv(Boolean(operadorAtual)));
  el('btnLogoutOperadorPdv')?.addEventListener('click', confirmarSairOperadorPdv);
  el('btnCancelarOperadorPdv')?.addEventListener('click', () => el('dlgOperadorPdv')?.close());
  el('btnVoltarMenuPdv')?.addEventListener('click', () => window.location.replace('/menu.html'));

  el('formOperadorPdv')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const st = el('statusDlgOperadorPdv');
    const btn = el('btnEntrarOperadorPdv');
    const username = el('pdvOpUsername').value.trim();
    const senha = el('pdvOpPassword').value;
    if (st) { st.textContent = ''; st.classList.remove('status-erro'); }
    btn.disabled = true;
    try {
      const r = await api('/api/vendas/pdv/operador', {
        method: 'POST',
        ignorar401: true,
        body: JSON.stringify({ username, senha }),
      });
      if (!r?.operador || !r?.operadorToken) {
        throw new Error('Resposta inválida do servidor ao autenticar operador.');
      }
      operadorAtual = r.operador;
      operadorToken = r.operadorToken;
      atualizarBadgeOperador();
      ativarModoTelaCheiaPdv(true);
      el('dlgOperadorPdv').close();
      setStatus(`Operador ${operadorAtual.nomeExibicao} conectado no PDV.`);
    } catch (err) {
      if (st) { st.textContent = err.message; st.classList.add('status-erro'); }
    } finally {
      btn.disabled = false;
    }
  });

  function abrirModalEscolhaProdutoPdv(termo, matches) {
    const dlg = el('dlgEscolherProdutoPdv');
    const tb = el('tbodyEscolherProdutoPdv');
    const sub = el('subDlgEscolherProdPdv');
    if (!dlg || !tb) return;
    if (sub) sub.textContent = `${matches.length} produtos encontrados para "${termo}". Escolha qual deseja selecionar ou adicionar:`;
    tb.replaceChildren();
    for (const p of matches) {
      const tr = document.createElement('tr');
      const tdCod = document.createElement('td');
      tdCod.textContent = p.codigo || '—';
      const tdNom = document.createElement('td');
      tdNom.textContent = p.nome || '—';
      const tdUn = document.createElement('td');
      tdUn.textContent = p.unidadeMedida || 'UN';
      const tdEst = document.createElement('td');
      const est = Number(p.estoqueAtual ?? 0);
      tdEst.textContent = Number.isInteger(est) ? String(est) : est.toFixed(3);
      const tdPre = document.createElement('td');
      const mlInfo = mapaMargemPorProduto.get(p.id);
      tdPre.textContent = mlInfo?.precoVendaCentavos ? moeda(mlInfo.precoVendaCentavos) : 'Sem preço';

      const tdAc = document.createElement('td');
      tdAc.style.display = 'flex';
      tdAc.style.gap = '6px';

      const btnSel = document.createElement('button');
      btnSel.type = 'button';
      btnSel.className = 'sec';
      btnSel.textContent = 'Selecionar';
      btnSel.style.width = 'auto';
      btnSel.style.margin = '0';
      btnSel.addEventListener('click', () => {
        if (el('pdvSelectProduto')) el('pdvSelectProduto').value = p.id;
        atualizarEstoquePreview();
        setStatus(`Produto selecionado: ${p.codigo || ''} - ${p.nome}`);
        dlg.close();
        el('pdvQtdRapida')?.focus();
        el('pdvQtdRapida')?.select?.();
      });

      const btnAdd = document.createElement('button');
      btnAdd.type = 'button';
      btnAdd.textContent = '+ Adicionar';
      btnAdd.style.width = 'auto';
      btnAdd.style.margin = '0';
      btnAdd.addEventListener('click', () => {
        if (el('pdvSelectProduto')) el('pdvSelectProduto').value = p.id;
        atualizarEstoquePreview();
        dlg.close();
        const qtd = Number(String(el('pdvQtdRapida')?.value || '1').replace(',', '.'));
        const desc = paraCentavos(el('pdvDescRapido')?.value);
        adicionarProdutoAoCarrinho(p.id, qtd, desc);
      });

      tdAc.append(btnSel, btnAdd);
      tr.append(tdCod, tdNom, tdUn, tdEst, tdPre, tdAc);
      tb.appendChild(tr);
    }
    dlg.showModal();
  }

  function pesquisarProdutoPdv(adicionarSeUnico = false) {
    const termo = (el('pdvBuscaProduto')?.value || '').trim().toLowerCase();
    if (!termo) {
      setStatus('Digite o código, código de barras ou nome para pesquisar.', true);
      el('pdvBuscaProduto')?.focus();
      return null;
    }

    if (/^2\d{12}$/.test(termo)) {
      const cod4 = termo.slice(1, 5).replace(/^0+/, '') || '0';
      const cod5 = termo.slice(1, 6).replace(/^0+/, '') || '0';
      const cod6 = termo.slice(1, 7).replace(/^0+/, '') || '0';
      const prodBalanca = produtos.find((p) => {
        const cNum = String(p.codigo || '').replace(/\D+/g, '').replace(/^0+/, '') || '0';
        return cNum === cod6 || cNum === cod5 || cNum === cod4 || String(p.codigoBarras || '') === termo;
      });
      if (prodBalanca) {
        const pesoKg = Number(termo.slice(7, 12)) / 1000;
        if (el('pdvSelectProduto')) el('pdvSelectProduto').value = prodBalanca.id;
        if (el('pdvQtdRapida') && pesoKg > 0) el('pdvQtdRapida').value = pesoKg.toFixed(3);
        atualizarEstoquePreview();
        setStatus(`Etiqueta de balança: ${prodBalanca.codigo} - ${prodBalanca.nome} (${pesoKg.toFixed(3)} ${prodBalanca.unidadeMedida || 'KG'})`);
        if (adicionarSeUnico && pesoKg > 0) {
          const desc = paraCentavos(el('pdvDescRapido')?.value);
          adicionarProdutoAoCarrinho(prodBalanca.id, pesoKg, desc);
        }
        return prodBalanca;
      }
    }

    const exato = produtos.find((p) =>
      String(p.codigo || '').toLowerCase() === termo
      || String(p.codigoBarras || '').toLowerCase() === termo
    );
    if (exato) {
      if (el('pdvSelectProduto')) el('pdvSelectProduto').value = exato.id;
      atualizarEstoquePreview();
      setStatus(`Produto selecionado: ${exato.codigo || ''} - ${exato.nome}`);
      if (adicionarSeUnico) {
        const qtd = Number(String(el('pdvQtdRapida')?.value || '1').replace(',', '.'));
        const desc = paraCentavos(el('pdvDescRapido')?.value);
        adicionarProdutoAoCarrinho(exato.id, qtd, desc);
      }
      return exato;
    }

    const matches = produtos.filter((p) =>
      String(p.codigo || '').toLowerCase().includes(termo)
      || String(p.codigoBarras || '').toLowerCase().includes(termo)
      || String(p.nome || '').toLowerCase().includes(termo)
    );
    if (!matches.length) {
      setStatus(`Nenhum produto encontrado para "${termo}".`, true);
      return null;
    }
    if (matches.length > 1) {
      setStatus(`${matches.length} produtos encontrados para "${termo}". Escolha na lista.`);
      abrirModalEscolhaProdutoPdv(termo, matches);
      return null;
    }
    const match = matches[0];
    if (el('pdvSelectProduto')) el('pdvSelectProduto').value = match.id;
    atualizarEstoquePreview();
    setStatus(`Produto selecionado: ${match.codigo || ''} - ${match.nome}`);
    if (adicionarSeUnico) {
      const qtd = Number(String(el('pdvQtdRapida')?.value || '1').replace(',', '.'));
      const desc = paraCentavos(el('pdvDescRapido')?.value);
      adicionarProdutoAoCarrinho(match.id, qtd, desc);
    }
    return match;
  }

  el('btnFecharEscolhaProdPdv')?.addEventListener('click', () => el('dlgEscolherProdutoPdv')?.close());
  el('pdvSelectProduto')?.addEventListener('change', () => {
    if (el('pdvValorDesejadoRapido')) el('pdvValorDesejadoRapido').value = '';
    atualizarEstoquePreview();
  });
  el('pdvQtdRapida')?.addEventListener('input', () => {
    if (el('pdvValorDesejadoRapido')) el('pdvValorDesejadoRapido').value = '';
    atualizarEstoquePreview();
  });
  el('pdvDescRapido')?.addEventListener('input', atualizarEstoquePreview);
  el('pdvValorDesejadoRapido')?.addEventListener('input', () => {
    const prodId = el('pdvSelectProduto')?.value || '';
    const prod = produtos.find((p) => p.id === prodId);
    if (!prod || !/^(KG|G|MG|TON)$/i.test(String(prod.unidadeMedida || '').trim())) return;
    const info = precosTabelados.get(prodId);
    const valDesejadoCent = paraCentavos(el('pdvValorDesejadoRapido')?.value || '0');
    if (!info?.precoVendaCentavos || valDesejadoCent <= 0) return;
    const qtdCalc = valDesejadoCent / Number(info.precoVendaCentavos);
    if (el('pdvQtdRapida')) el('pdvQtdRapida').value = qtdCalc.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
    atualizarEstoquePreview();
  });
  el('pdvPagamentoMisto')?.addEventListener('change', () => {
    atualizarPagamentoMistoPdv();
    const misto = Boolean(el('pdvPagamentoMisto')?.checked);
    const f1 = el('pdvFormaPagamento')?.value || '';
    const f2 = el('pdvFormaPagamento2')?.value || '';
    if (el('boxPdvChavePix')) el('boxPdvChavePix').hidden = !(f1 === 'PIX' || (misto && f2 === 'PIX'));
  });
  el('pdvValorForma1')?.addEventListener('input', () => atualizarPagamentoMistoPdv());
  el('pdvFormaPagamento2')?.addEventListener('change', () => {
    selecionarContaPadraoPorForma(el('pdvContaBancariaId2'), el('pdvFormaPagamento2')?.value || '');
    const misto = Boolean(el('pdvPagamentoMisto')?.checked);
    const f1 = el('pdvFormaPagamento')?.value || '';
    const f2 = el('pdvFormaPagamento2')?.value || '';
    if (el('boxPdvChavePix')) el('boxPdvChavePix').hidden = !(f1 === 'PIX' || (misto && f2 === 'PIX'));
  });
  el('btnPesquisarProdutoPdv')?.addEventListener('click', () => pesquisarProdutoPdv(false));

  el('btnAddPdvItem')?.addEventListener('click', () => {
    const prodId = el('pdvSelectProduto').value;
    const qtd = Number(String(el('pdvQtdRapida').value || '1').replace(',', '.'));
    const desc = paraCentavos(el('pdvDescRapido')?.value);
    adicionarProdutoAoCarrinho(prodId, qtd, desc);
  });

  el('pdvBuscaProduto')?.addEventListener('keydown', (e) => {
    if (e.key === 'F9') {
      e.preventDefault();
      pesquisarProdutoPdv(false);
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    pesquisarProdutoPdv(true);
  });

  el('pdvIncluirCliente')?.addEventListener('change', () => {
    const incluir = Boolean(el('pdvIncluirCliente').checked);
    if (el('boxPdvCliente')) el('boxPdvCliente').hidden = !incluir;
    if (incluir && el('pdvClienteId') && !el('pdvClienteId').value && clientes[0]) {
      el('pdvClienteId').value = clientes[0].id;
    }
  });
  el('pdvDescontoGeral')?.addEventListener('input', recalcularTotais);
  el('pdvValorRecebido')?.addEventListener('input', () => atualizarTrocoPdv());
  function selecionarContaPadraoPorForma(selectTarget = null, formaTarget = null) {
    const sel = selectTarget || el('pdvContaBancariaId');
    const forma = formaTarget || el('pdvFormaPagamento')?.value || '';
    const misto = Boolean(el('pdvPagamentoMisto')?.checked);
    const f1 = el('pdvFormaPagamento')?.value || '';
    const f2 = el('pdvFormaPagamento2')?.value || '';
    if (el('boxPdvChavePix')) el('boxPdvChavePix').hidden = !(f1 === 'PIX' || (misto && f2 === 'PIX'));
    if (!sel || !bancos.length) return;
    if (forma === 'DINHEIRO') {
      const caixa = bancos.find((x) => x.provedor === 'caixa' || /caixa/i.test(x.nomeIdentificacao || x.nomeBanco || ''));
      if (caixa) { sel.value = caixa.id; return; }
    } else if (forma === 'PIX') {
      const bancoNormal = bancos.find((x) => x.provedor !== 'caixa');
      if (bancoNormal) { sel.value = bancoNormal.id; return; }
    }
    if (!sel.value && bancos[0]) sel.value = bancos[0].id;
  }

  el('pdvFormaPagamento')?.addEventListener('change', () => selecionarContaPadraoPorForma());
  el('pdvReceberAgora')?.addEventListener('change', () => {
    el('boxPdvRecebimento').hidden = !el('pdvReceberAgora').checked;
  });
  el('btnNovaVendaPdv')?.addEventListener('click', confirmarNovaVendaPdv);
  el('btnImprimirPdv')?.addEventListener('click', () => imprimirComprovantePdv());
  el('btnFinalizarPdv')?.addEventListener('click', finalizarVenda);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F2') {
      e.preventDefault();
      finalizarVenda();
    } else if (e.key === 'F4') {
      e.preventDefault();
      confirmarNovaVendaPdv();
    } else if (e.key === 'F8') {
      e.preventDefault();
      el('pdvBuscaProduto')?.focus();
    } else if (e.key === 'F9') {
      e.preventDefault();
      pesquisarProdutoPdv(false);
    }
  });

  Promise.all([
    api('/api/clientes?status=ATIVO'),
    api('/api/cadastros/produtos?status=ATIVO'),
    api('/api/cadastros/condicoes-pagamento?status=ATIVA'),
    api('/api/estoque/depositos?ativos=1').catch(() => ({ depositos: [] })),
    api('/api/cadastros/bancos').catch(() => ({ bancos: [] })),
    api('/api/cadastros/margens-lucro').catch(() => ({ itens: [] })),
    api('/api/vendas/pdv/pix/chaves').catch(() => ({ chaves: [] })),
  ]).then(([c, p, cp, dep, b, ml, px]) => {
    clientes = c.clientes || [];
    produtos = p.produtos || [];
    condicoes = cp.condicoes || [];
    depositos = dep.depositos || [];
    bancos = (b.bancos || []).filter((x) => x && x.ativa === true);
    precosTabelados = new Map((ml.itens || []).map((it) => [it.produtoId, it]));
    chavesPix = px.chaves || [];

    preencherSelect(el('pdvClienteId'), clientes, (x) => `${x.codigoFormatado} - ${x.nomeSistema}`, 'Selecione o cliente...');
    const cliPadrao = clientes.find((x) => /consumidor/i.test(x.nomeSistema || '')) || clientes[0];
    if (cliPadrao) el('pdvClienteId').value = cliPadrao.id;

    preencherSelect(el('pdvSelectProduto'), produtos, (x) => `${x.codigo || ''} - ${x.nome} (${x.unidadeMedida})`, 'Selecione o produto...');
    preencherSelect(el('pdvDepositoId'), depositos, (d) => `${d.codigo ? `${d.codigo} - ` : ''}${d.nome}`, depositos.length ? null : 'Nenhum depósito ativo');
    if (depositos[0]) el('pdvDepositoId').value = depositos[0].id;

    preencherSelect(el('pdvCondicaoId'), condicoes, (x) => x.nome, 'Selecione a condição...');
    const condVista = obterCondicaoAVistaPadrao();
    if (condVista) el('pdvCondicaoId').value = condVista.id;

    preencherSelect(
      el('pdvContaBancariaId'),
      bancos,
      (x) => x.provedor === 'caixa'
        ? `${x.nomeIdentificacao || x.nomeBanco || 'Caixa'} (Dinheiro em Mãos)`
        : `${x.nomeBanco || 'Banco'}${x.agencia ? ` (${x.agencia})` : ''}`,
      bancos.length ? null : 'Nenhuma conta ativa'
    );
    preencherSelect(
      el('pdvContaBancariaId2'),
      bancos,
      (x) => x.provedor === 'caixa'
        ? `${x.nomeIdentificacao || x.nomeBanco || 'Caixa'} (Dinheiro em Mãos)`
        : `${x.nomeBanco || 'Banco'}${x.agencia ? ` (${x.agencia})` : ''}`,
      bancos.length ? null : 'Nenhuma conta ativa'
    );
    selecionarContaPadraoPorForma(el('pdvContaBancariaId2'), el('pdvFormaPagamento2')?.value || 'PIX');
    preencherSelect(
      el('pdvChavePixId'),
      chavesPix,
      (c) => `${c.apelido || 'Chave'} (${c.tipo || ''} - ${c.chaveMascarada || ''})`,
      chavesPix.length ? null : 'Nenhuma chave Pix cadastrada'
    );
    if (chavesPix[0] && el('pdvChavePixId')) el('pdvChavePixId').value = chavesPix[0].id;
    selecionarContaPadraoPorForma();

    renderCarrinho();
    atualizarBadgeOperador();
    return Promise.all([
      carregarUltimasVendas().catch(() => {}),
      carregarEstadoCaixaPdv().catch(() => {}),
    ]);
  }).catch((err) => setStatus(err.message, true));

  atualizarBadgeOperador();
  ativarModoTelaCheiaPdv(false);
  abrirModalOperadorPdv(false);
})();
