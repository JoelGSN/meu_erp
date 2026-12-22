(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);
  const state = {
    usuario: null,
    lista: [],
    produtosAtivos: [],
    contagens: new Map(),
    resultadoAtual: null,
    operacaoId: null,
  };

  const hoje = () => new Date().toISOString().slice(0, 10);
  const fmt = (v) => v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 6 });

  const temPermissao = (nome) => {
    const flags = state.usuario?.flags || {};
    return ['ADMIN', 'PROPRIETARIO'].includes(String(state.usuario?.perfil || '')) ||
      flags[nome] === true || Number(flags[nome]) === 1;
  };
  const podeExcluir = () => temPermissao('estoque.inventario.excluir') || temPermissao('estoque.inventario.gerenciar');

  function setStatus(id, msg, erro) {
    const el = $(id);
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('erro', Boolean(erro));
  }

  async function api(url, options) {
    const headers = { 'Content-Type': 'application/json', ...(options?.headers || {}) };
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    if (token) headers['x-session-token'] = token;
    const resp = await fetch(url, { ...(options || {}), headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || 'Erro na operação.');
    return data;
  }

  function mostrarTela(secaoId) {
    ['secLista', 'secContagem', 'secResultado'].forEach((id) => {
      $(id).hidden = id !== secaoId;
    });
  }

  async function carregarLista() {
    const params = new URLSearchParams({
      dataInicial: $('filtroDataIni').value,
      dataFinal: $('filtroDataFim').value,
      usuario: $('filtroUsuario').value.trim(),
    });
    setStatus('statusLista', 'Carregando inventários...');
    const data = await api(`/api/estoque/inventarios?${params}`);
    state.lista = data.inventarios || [];
    const tbody = $('tbodyInventarios');
    if (!state.lista.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.className = 'muted';
      td.textContent = 'Nenhum inventário realizado.';
      tr.appendChild(td);
      tbody.replaceChildren(tr);
    } else {
      const permitirExclusao = podeExcluir();
      tbody.replaceChildren(...state.lista.map((inv) => {
        const tr = document.createElement('tr');
        [
          inv.codigo,
          inv.dataInventario ? inv.dataInventario.split('-').reverse().join('/') : '—',
          new Date(inv.criadoEm).toLocaleString('pt-BR'),
          inv.usuarioResponsavel || '—',
          fmt(inv.totalProdutos),
          fmt(inv.totalDivergencias),
        ].forEach((val) => {
          const td = document.createElement('td');
          td.textContent = val;
          tr.appendChild(td);
        });
        const tdAc = document.createElement('td');
        const box = document.createElement('div');
        box.className = 'acoes-linha';
        [['consultar', 'Consultar'], ['excluir', 'Excluir']].forEach(([acao, txt]) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sec';
          btn.dataset.acao = acao;
          btn.dataset.id = inv.id;
          btn.dataset.codigo = inv.codigo;
          btn.textContent = txt;
          if (acao === 'excluir') btn.hidden = !permitirExclusao;
          box.appendChild(btn);
        });
        tdAc.appendChild(box);
        tr.appendChild(tdAc);
        return tr;
      }));
    }
    setStatus('statusLista', `${state.lista.length} inventário(s) encontrado(s).`);
  }

  function renderContagem() {
    const busca = $('buscaContagem').value.trim().toLowerCase();
    const filtrados = state.produtosAtivos.filter((p) => {
      if (!busca) return true;
      return p.codigo.toLowerCase().includes(busca) || p.nome.toLowerCase().includes(busca);
    });
    const tbody = $('tbodyContagem');
    if (!filtrados.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.className = 'muted';
      td.textContent = 'Nenhum produto ativo encontrado.';
      tr.appendChild(td);
      tbody.replaceChildren(tr);
      return;
    }
    tbody.replaceChildren(...filtrados.map((p) => {
      const vals = state.contagens.get(p.id) || { c1: '', c2: '', c3: '' };
      const tr = document.createElement('tr');
      [p.codigo, p.nome, p.marca || '—', p.unidadeMedida].forEach((val) => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      });
      ['c1', 'c2', 'c3'].forEach((campo) => {
        const td = document.createElement('td');
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.min = '0';
        inp.step = '0.000001';
        inp.className = 'input-c3';
        inp.dataset.campo = campo;
        inp.required = true;
        inp.value = vals[campo];
        inp.addEventListener('input', () => {
          const atual = state.contagens.get(p.id) || { c1: '', c2: '', c3: '' };
          atual[campo] = inp.value;
          state.contagens.set(p.id, atual);
        });
        td.appendChild(inp);
        tr.appendChild(td);
      });
      return tr;
    }));
  }

  async function iniciarNovoInventario() {
    setStatus('statusLista', 'Carregando produtos ativos...');
    try {
      const data = await api('/api/estoque/inventarios/produtos-ativos');
      state.produtosAtivos = data.produtos || [];
      if (!state.produtosAtivos.length) {
        return setStatus('statusLista', 'Não existem produtos ativos cadastrados para inventariar.', true);
      }
      state.contagens = new Map();
      state.produtosAtivos.forEach((p) => state.contagens.set(p.id, { c1: '', c2: '', c3: '' }));
      state.operacaoId = crypto.randomUUID();
      $('buscaContagem').value = '';
      setStatus('statusContagem', `${state.produtosAtivos.length} produto(s) ativo(s) carregado(s).`);
      renderContagem();
      mostrarTela('secContagem');
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }
  }

  function validarAntesSalvar() {
    let faltantes = 0;
    for (const p of state.produtosAtivos) {
      const vals = state.contagens.get(p.id) || {};
      if (String(vals.c1).trim() === '' || String(vals.c2).trim() === '' || String(vals.c3).trim() === '') {
        faltantes += 1;
      }
    }
    if (faltantes > 0) {
      setStatus('statusContagem', `Existem ${faltantes} produto(s) com alguma contagem vazia. Preencha os três campos para todos os produtos (use 0 se não houver unidades).`, true);
      return false;
    }
    setStatus('statusContagem', '');
    $('dataInventarioConfirm').value = hoje();
    $('obsInventarioConfirm').value = '';
    $('dialogSalvar').showModal();
    return true;
  }

  async function confirmarESalvar(ev) {
    ev.preventDefault();
    const dataInventario = $('dataInventarioConfirm').value;
    if (!dataInventario) return;
    const btn = $('btnConfirmarSalvar');
    btn.disabled = true;
    try {
      const itens = state.produtosAtivos.map((p) => {
        const vals = state.contagens.get(p.id);
        return {
          produtoId: p.id,
          contagem1: vals.c1,
          contagem2: vals.c2,
          contagem3: vals.c3,
        };
      });
      const res = await api('/api/estoque/inventarios', {
        method: 'POST',
        body: JSON.stringify({
          operacaoId: state.operacaoId,
          dataInventario,
          observacoes: $('obsInventarioConfirm').value.trim(),
          itens,
        }),
      });
      $('dialogSalvar').close();
      exibirResultado(res.inventario);
      await carregarLista();
    } catch (e) {
      $('dialogSalvar').close();
      setStatus('statusContagem', e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  const SIT_LABELS = { SEM_DIVERGENCIA: 'Sem divergência', FALTA: 'Falta', SOBRA: 'Sobra' };

  function exibirResultado(inv) {
    state.resultadoAtual = inv;
    $('tituloResultado').textContent = `Inventário ${inv.codigo}`;
    $('subResultado').textContent = `Data do inventário: ${inv.dataInventario.split('-').reverse().join('/')} · Realizado em: ${new Date(inv.criadoEm).toLocaleString('pt-BR')} · Responsável: ${inv.usuarioResponsavel || '—'}`;
    const r = inv.resumo || {};
    $('resTotal').textContent = fmt(r.totalProdutos);
    $('resSemDiv').textContent = fmt(r.semDivergencia);
    $('resFalta').textContent = fmt(r.comFalta);
    $('resSobra').textContent = fmt(r.comSobra);
    $('resTotalDiv').textContent = fmt(r.totalDivergencias);
    $('btnExcluirResultado').hidden = !podeExcluir();

    $('tbodyResultado').replaceChildren(...(inv.itens || []).map((it) => {
      const tr = document.createElement('tr');
      if (it.temDivergenciaContagens) tr.classList.add('linha-div-contagem');
      for (let i = 0; i < 10; i += 1) tr.appendChild(document.createElement('td'));
      tr.children[0].textContent = it.produtoCodigo;
      tr.children[1].textContent = it.produtoNome;
      if (it.temDivergenciaContagens) {
        const tag = document.createElement('span');
        tag.className = 'tag-div-contagem';
        tag.textContent = 'Contagens divergentes';
        tr.children[1].append(tag);
      }
      tr.children[2].textContent = it.unidadeMedida;
      tr.children[3].textContent = fmt(it.contagem1);
      tr.children[4].textContent = fmt(it.contagem2);
      tr.children[5].textContent = fmt(it.contagem3);
      tr.children[6].textContent = fmt(it.quantidadeInventariada);
      tr.children[7].textContent = fmt(it.saldoSistema);
      const dif = Number(it.diferenca || 0);
      tr.children[8].textContent = dif > 0 ? `+${fmt(dif)}` : fmt(dif);
      tr.children[8].className = it.situacao === 'FALTA' ? 'dif-falta' : it.situacao === 'SOBRA' ? 'dif-sobra' : '';
      tr.children[9].textContent = SIT_LABELS[it.situacao] || it.situacao;
      tr.children[9].className = tr.children[8].className;
      return tr;
    }));
    setStatus('statusResultado', '');
    mostrarTela('secResultado');
  }

  async function consultarInventario(id) {
    try {
      const data = await api(`/api/estoque/inventarios/${encodeURIComponent(id)}`);
      exibirResultado(data.inventario);
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }
  }

  async function excluir(id, codigo) {
    if (!window.confirm(`Deseja excluir definitivamente o inventário ${codigo}? Esta ação não pode ser desfeita.`)) return;
    try {
      await api(`/api/estoque/inventarios/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (state.resultadoAtual?.id === id) {
        state.resultadoAtual = null;
        mostrarTela('secLista');
      }
      setStatus('statusLista', `Inventário ${codigo} excluído com sucesso.`);
      await carregarLista();
    } catch (e) {
      setStatus('statusLista', e.message, true);
      setStatus('statusResultado', e.message, true);
    }
  }

  async function exportarCsv() {
    if (!state.resultadoAtual) return;
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    const resp = await fetch(`/api/estoque/inventarios/${encodeURIComponent(state.resultadoAtual.id)}/exportar`, {
      headers: token ? { 'x-session-token': token } : {},
    });
    if (!resp.ok) return setStatus('statusResultado', 'Não foi possível exportar o resultado.', true);
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `inventario-${state.resultadoAtual.codigo.toLowerCase()}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportarPlanilhaContagem() {
    if (!state.produtosAtivos.length) return;
    const escapar = (v) => `"${String(v ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
    const cabecalho = ['Código', 'Descrição', 'Marca', 'Unidade', 'Contagem 1', 'Contagem 2', 'Contagem 3'].map(escapar).join(';');
    const linhas = state.produtosAtivos.map((p) => [
      p.codigo,
      p.nome,
      p.marca || '',
      p.unidadeMedida,
      '',
      '',
      '',
    ].map(escapar).join(';'));
    const csv = `\uFEFF${[cabecalho, ...linhas].join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ficha-contagem-inventario-${hoje()}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  document.addEventListener('DOMContentLoaded', async () => {
    try {
      const authData = await api('/api/auth/me');
      state.usuario = authData.usuario;
      await carregarLista();
    } catch (e) {
      setStatus('statusLista', e.message, true);
    }

    $('btnNovoInventario').addEventListener('click', iniciarNovoInventario);
    $('btnImprimirContagem').addEventListener('click', () => window.print());
    $('btnExportarContagemCsv').addEventListener('click', exportarPlanilhaContagem);
    $('btnCancelarContagem').addEventListener('click', () => mostrarTela('secLista'));
    $('buscaContagem').addEventListener('input', renderContagem);
    $('btnAbrirModalSalvar').addEventListener('click', validarAntesSalvar);
    $('btnFecharDialog').addEventListener('click', () => $('dialogSalvar').close());
    $('formConfirmarSalvar').addEventListener('submit', confirmarESalvar);

    $('btnFiltrar').addEventListener('click', () => carregarLista().catch((e) => setStatus('statusLista', e.message, true)));
    ['filtroDataIni', 'filtroDataFim'].forEach((id) => $(id).addEventListener('change', () => $('btnFiltrar').click()));
    $('filtroUsuario').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('btnFiltrar').click(); } });

    $('tbodyInventarios').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-acao]');
      if (!btn) return;
      if (btn.dataset.acao === 'consultar') consultarInventario(btn.dataset.id);
      else if (btn.dataset.acao === 'excluir') excluir(btn.dataset.id, btn.dataset.codigo);
    });

    $('btnImprimir').addEventListener('click', () => window.print());
    $('btnExportarCsv').addEventListener('click', exportarCsv);
    $('btnExcluirResultado').addEventListener('click', () => {
      if (state.resultadoAtual) excluir(state.resultadoAtual.id, state.resultadoAtual.codigo);
    });
    $('btnVoltarLista').addEventListener('click', () => mostrarTela('secLista'));
  });
})();
