/*
  ARQUIVO: frontend/js/bancoInterApp.js
  Tela de Extrato/Contas (protegida por login).
  - Seletor de banco cadastrado para direcionar a consulta por itemId.
  - Nao exibe saldo/extrato antes da consulta com senha.
  - Senha de acao solicitada no momento da consulta (nao fica visivel).
  - Hard Refresh limpa estado sensivel e recarrega.
  - Sem token/segredo exposto na tela.
*/

const CHAVE_SESSAO = 'api_banco_sessao_token';
const formatadorMoedaBRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

const estado = {
  bancosCadastrados: [],
  bancoSelecionadoId: '',
  contas: [],
  transacoesCarregadas: [],
  transacoesFiltradas: [],
  saldoVisivel: false,
};

function el(id) { return document.getElementById(id); }
function clonarTemplate(id) { return el(id).content.cloneNode(true); }
function definirTexto(raiz, campo, valor) {
  raiz.querySelector(`[data-field="${campo}"]`).textContent = valor ?? '';
}
function mostrarMensagem(elemento, mensagem, erro = false) {
  const conteudo = clonarTemplate('templateMensagemExtrato');
  const status = conteudo.querySelector('.status');
  status.textContent = mensagem;
  status.classList.toggle('erro', erro);
  elemento.replaceChildren(conteudo);
}
function mostrarLinhaVazia(elemento, colunas, mensagem) {
  const linha = clonarTemplate('templateLinhaVaziaExtrato');
  const celula = linha.querySelector('td');
  celula.colSpan = colunas;
  celula.textContent = mensagem;
  elemento.replaceChildren(linha);
}
function formatarMoeda(v) { return formatadorMoedaBRL.format(Number(v || 0)); }
function formatarDataBR(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR');
}
function mascararDataBr(valor) {
  const d = String(valor || '').replace(/\D/g, '').slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0,2)}/${d.slice(2)}`;
  return `${d.slice(0,2)}/${d.slice(2,4)}/${d.slice(4)}`;
}
function dataBrParaIsoDate(valor) {
  const m = String(valor || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const dia=+m[1], mes=+m[2], ano=+m[3];
  const dt = new Date(Date.UTC(ano, mes-1, dia));
  if (dt.getUTCFullYear()!==ano || dt.getUTCMonth()+1!==mes || dt.getUTCDate()!==dia) return null;
  return `${ano}-${String(mes).padStart(2,'0')}-${String(dia).padStart(2,'0')}`;
}
function dataFiltroMs(valor, fimDoDia) {
  const iso = dataBrParaIsoDate(valor);
  if (!iso) return null;
  const ms = new Date(`${iso}T${fimDoDia ? '23:59:59.999' : '00:00:00.000'}`).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function getSessaoToken() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal() { try { sessionStorage.removeItem(CHAVE_SESSAO); } catch(_){} try { localStorage.removeItem(CHAVE_SESSAO); } catch(_){} }

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = getSessaoToken();
  if (token) headers['x-session-token'] = token;
  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401) {
      limparSessaoLocal();
      window.location.replace('/login.html');
    }
    if (resp.status === 403) {
      const msg = 'Acesso negado. Você não tem permissão para acessar este módulo. Entre em contato com o administrador.';
      if (typeof window.mostrarModalAcessoNegado === 'function') window.mostrarModalAcessoNegado(msg);
      else { window.alert(msg); window.location.replace('/menu.html'); }
      throw new Error('Acesso negado.');
    }
    throw new Error(data.error || 'Erro na requisição.');
  }
  return data;
}

function setStatus(msg, erro) {
  const n = el('statusConsulta');
  if (!n) return;
  n.textContent = msg || '';
  n.classList.toggle('erro', Boolean(erro));
}

function setStatusBancos(msg, erro) {
  const n = el('statusBancosCadastro');
  if (!n) return;
  n.textContent = msg || '';
  n.classList.toggle('erro', Boolean(erro));
}

function obterBancoSelecionado() {
  return estado.bancosCadastrados.find(b => b.id === estado.bancoSelecionadoId) || null;
}

function atualizarLogoBancoTopo(banco) {
  const img = el('logoBancoTopo');
  if (!img) return;
  const logoUrl = banco && banco.logoUrl ? String(banco.logoUrl) : '';
  if (logoUrl) {
    img.src = logoUrl;
    img.alt = banco?.nomeBanco ? `Logo ${banco.nomeBanco}` : 'Logo do banco';
    img.classList.add('visivel');
  } else {
    img.removeAttribute('src');
    img.alt = '';
    img.classList.remove('visivel');
  }
}

function ocultarSaldoEExtrato(mensagemContas, mensagemTabela) {
  estado.saldoVisivel = false;
  estado.contas = [];
  estado.transacoesCarregadas = [];
  estado.transacoesFiltradas = [];
  const msgContas = mensagemContas || 'Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".';
  const msgTabela = mensagemTabela || 'Extrato oculto. Confirme sua senha para consultar.';
  mostrarMensagem(el('contasBancoInter'), msgContas);
  mostrarLinhaVazia(el('tabelaTransacoes'), 6, msgTabela);
  el('contadorTransacoes').textContent = 'Exibindo 0 de 0 transacoes';
  const selConta = el('filtroConta');
  if (selConta) {
    const opcao = clonarTemplate('templateOpcaoConta');
    const elemento = opcao.querySelector('option');
    elemento.value = ''; elemento.textContent = 'Todas';
    selConta.replaceChildren(opcao);
  }
}

function renderizarSeletorBancos() {
  const sel = el('filtroBanco');
  if (!sel) return;
  const bancos = Array.isArray(estado.bancosCadastrados) ? estado.bancosCadastrados : [];
  if (bancos.length === 0) {
    const opcao = clonarTemplate('templateOpcaoBanco');
    const elemento = opcao.querySelector('option');
    elemento.value = ''; elemento.textContent = 'Nenhum banco cadastrado';
    sel.replaceChildren(opcao);
    sel.disabled = true;
    estado.bancoSelecionadoId = '';
    atualizarLogoBancoTopo(null);
    setStatusBancos('Nenhum banco cadastrado. Cadastre um banco na tela de Cadastro para consultar o extrato.', true);
    ocultarSaldoEExtrato(
      'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.',
      'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.'
    );
    return;
  }

  sel.disabled = false;
  const opcoes = [clonarTemplate('templateOpcaoBanco')];
  const primeiraOpcao = opcoes[0].querySelector('option');
  primeiraOpcao.value = ''; primeiraOpcao.textContent = 'Selecione um banco...';
  bancos.forEach(b => {
    const nome = b.nomeBanco || 'Banco';
    const ispb = b.ispb ? ` (ISPB ${b.ispb})` : '';
    const opcao = clonarTemplate('templateOpcaoBanco');
    const elemento = opcao.querySelector('option');
    elemento.value = b.id; elemento.textContent = `${nome}${ispb}`;
    opcoes.push(opcao);
  });
  sel.replaceChildren(...opcoes);

  if (estado.bancoSelecionadoId && bancos.some(b => b.id === estado.bancoSelecionadoId)) {
    sel.value = estado.bancoSelecionadoId;
  } else if (bancos.length === 1) {
    estado.bancoSelecionadoId = bancos[0].id;
    sel.value = estado.bancoSelecionadoId;
  } else {
    estado.bancoSelecionadoId = '';
    sel.value = '';
  }

  if (!estado.bancoSelecionadoId) {
    setStatusBancos('Selecione um banco para consultar saldo e extrato.');
    atualizarLogoBancoTopo(null);
    ocultarSaldoEExtrato(
      'Selecione um banco cadastrado para consultar saldo e extrato.',
      'Selecione um banco para consultar o extrato.'
    );
  } else {
    const banco = obterBancoSelecionado();
    atualizarLogoBancoTopo(banco);
    setStatusBancos(banco ? `Banco selecionado: ${banco.nomeBanco || 'Banco'}.` : '');
  }
}

async function carregarBancosCadastrados() {
  try {
    const r = await api('/api/cadastros/bancos');
    estado.bancosCadastrados = Array.isArray(r.bancos) ? r.bancos : [];
    renderizarSeletorBancos();
  } catch (e) {
    estado.bancosCadastrados = [];
    renderizarSeletorBancos();
    setStatusBancos(`Erro ao carregar bancos cadastrados: ${e.message}`, true);
  }
}

function renderizarContas(contas) {
  estado.contas = Array.isArray(contas) ? contas : [];
  const sel = el('filtroConta');
  const atual = sel.value;
  const opcoes = [clonarTemplate('templateOpcaoConta')];
  const primeiraOpcao = opcoes[0].querySelector('option');
  primeiraOpcao.value = ''; primeiraOpcao.textContent = 'Todas';
  estado.contas.forEach(conta => {
    const opcao = clonarTemplate('templateOpcaoConta');
    const elemento = opcao.querySelector('option');
    elemento.value = conta.id; elemento.textContent = `${conta.nome || banco?.nomeBanco || conta.numero || 'Conta'} (${conta.tipo || ''})`;
    opcoes.push(opcao);
  });
  sel.replaceChildren(...opcoes);
  sel.value = atual;

  if (!estado.saldoVisivel) {
    mostrarMensagem(el('contasBancoInter'), 'Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".');
    return;
  }

  if (!estado.contas.length) {
    mostrarMensagem(el('contasBancoInter'), 'Nenhuma conta encontrada para o banco selecionado.');
    return;
  }
  const cartoes = estado.contas.map(conta => {
    const cartao = clonarTemplate('templateCartaoConta');
    definirTexto(cartao, 'nome', conta.nome || 'Conta');
    definirTexto(cartao, 'tipo', conta.tipo || '');
    definirTexto(cartao, 'detalhe', `${conta.subtipo || ''} ${conta.numero ? '· ' + conta.numero : ''}`);
    const saldo = cartao.querySelector('[data-field="saldo"]');
    saldo.textContent = formatarMoeda(conta.saldo);
    saldo.classList.add(Number(conta.saldo) >= 0 ? 'pos' : 'neg');
    definirTexto(cartao, 'limiteDisponivel', conta.limite_disponivel == null ? '-' : formatarMoeda(conta.limite_disponivel));
    definirTexto(cartao, 'limiteTotal', conta.limite_total == null ? '-' : formatarMoeda(conta.limite_total));
    return cartao;
  });
  el('contasBancoInter').replaceChildren(...cartoes);
}

function nomeConta(id) {
  const c = estado.contas.find(x => x.id === id);
  return c ? (c.nome || c.id) : id;
}

function renderizarTransacoes(lista) {
  estado.transacoesFiltradas = Array.isArray(lista) ? lista : [];
  el('contadorTransacoes').textContent = `Exibindo ${estado.transacoesFiltradas.length} de ${estado.transacoesCarregadas.length} transacoes`;
  if (!estado.transacoesFiltradas.length) {
    mostrarLinhaVazia(el('tabelaTransacoes'), 6, 'Nenhuma transacao encontrada para os filtros.');
    return;
  }
  const linhas = estado.transacoesFiltradas.map(transacao => {
    const linha = clonarTemplate('templateTransacao');
    definirTexto(linha, 'data', formatarDataBR(transacao.data));
    definirTexto(linha, 'conta', nomeConta(transacao.account_id));
    definirTexto(linha, 'tipoConta', transacao.tipo_conta || '');
    definirTexto(linha, 'descricao', transacao.descricao || '');
    definirTexto(linha, 'categoria', transacao.categoria || '');
    definirTexto(linha, 'metodo', transacao.metodo_pagamento || '');
    const valor = linha.querySelector('[data-field="valor"]');
    valor.textContent = formatarMoeda(transacao.valor);
    valor.classList.add(Number(transacao.valor) >= 0 ? 'pos' : 'neg');
    return linha;
  });
  el('tabelaTransacoes').replaceChildren(...linhas);
}

function aplicarFiltrosLocais() {
  const conta = el('filtroConta').value || '';
  const tipo = (el('filtroTipoConta').value || '').toUpperCase();
  const cat = (el('filtroCategoria').value || '').toLowerCase().trim();
  const de = dataFiltroMs(el('filtroDataDe').value, false);
  const ate = dataFiltroMs(el('filtroDataAte').value, true);
  const filtradas = estado.transacoesCarregadas.filter(t => {
    if (conta && t.account_id !== conta) return false;
    if (tipo && String(t.tipo_conta || '').toUpperCase() !== tipo) return false;
    if (cat && !String(t.categoria || '').toLowerCase().includes(cat)) return false;
    const ms = new Date(t.data).getTime();
    if (Number.isNaN(ms)) return false;
    if (de !== null && ms < de) return false;
    if (ate !== null && ms > ate) return false;
    return true;
  });
  estado.transacoesFiltradas = filtradas;
  renderizarTransacoes(filtradas);
}

function exportarExtratoCsv() {
  const lista = estado.transacoesFiltradas || estado.transacoesCarregadas || [];
  if (!lista.length) return setStatus('Consulte o extrato antes de exportar CSV.', true);
  const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const linhas = [
    ['Data', 'Conta', 'Tipo_Conta', 'Descricao', 'Categoria', 'Metodo_Pagamento', 'Valor_BRL'],
    ...lista.map((t) => [
      formatarDataBR(t.data),
      nomeConta(t.account_id),
      t.tipo_conta || '',
      t.descricao || '',
      t.categoria || '',
      t.metodo_pagamento || '',
      Number(t.valor || 0).toFixed(2).replace('.', ','),
    ]),
  ];
  const csv = '\uFEFF' + linhas.map((l) => l.map(escCsv).join(';')).join('\r\n') + '\r\n';
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `extrato-bancario-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function obterItemIdBancoSelecionado() {
  const banco = obterBancoSelecionado();
  if (!banco) return { banco: null, itemId: '' };
  return { banco, itemId: String(banco.itemId || '').trim() };
}

async function sincronizarBancoSelecionado() {
  const { banco, itemId } = obterItemIdBancoSelecionado();
  if (!banco) {
    ocultarSaldoEExtrato(
      estado.bancosCadastrados.length === 0
        ? 'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.'
        : 'Selecione um banco cadastrado para consultar saldo e extrato.',
      estado.bancosCadastrados.length === 0
        ? 'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.'
        : 'Selecione um banco para consultar o extrato.'
    );
    return setStatus(estado.bancosCadastrados.length === 0 ? 'Cadastre um banco para sincronizar.' : 'Selecione um banco antes de sincronizar.', true);
  }
  if (!itemId) return setStatus('Banco selecionado sem itemId de conexao. Revise o cadastro do banco.', true);

  const btn = el('botaoSincronizarBanco');
  if (btn) btn.disabled = true;
  ocultarSaldoEExtrato('Saldo oculto. Sincronizacao em andamento. Confirme sua senha para consultar.', 'Extrato oculto. Sincronizacao em andamento.');
  setStatus(`Solicitando atualização na instituição financeira para "${banco.nomeBanco || 'banco selecionado'}"...`);
  let avisoAtualizacaoPluggy = '';
  try {
    try {
      const att = await api('/api/pluggy/item/atualizar', {
        method: 'POST',
        body: JSON.stringify({ itemId }),
      });
      if (att?.requerAcaoUsuario) {
        avisoAtualizacaoPluggy = `Atenção: conexão Pluggy retornou ${att.item?.status || 'pendência'} (pode exigir MFA/reconexão). `;
      }
    } catch (errAtt) {
      if (/Meu Pluggy/i.test(errAtt?.message || '')) {
        avisoAtualizacaoPluggy = 'Item Meu Pluggy: atualize pelo Meu Pluggy caso falte alguma movimentação recente. ';
      } else {
        avisoAtualizacaoPluggy = `Aviso ao atualizar na Pluggy: ${errAtt.message}. `;
      }
    }

    setStatus(`Sincronizando transações de "${banco.nomeBanco || 'banco selecionado'}"...`);
    const resumo = await api('/api/pluggy/sync', {
      method: 'POST',
      body: JSON.stringify({ itemId }),
    });
    const contas = resumo?.contas || {};
    const trans = resumo?.transacoes || {};
    const avisos = Array.isArray(resumo?.avisos) ? resumo.avisos.filter(Boolean) : [];
    const partes = [
      avisoAtualizacaoPluggy + `Sincronizacao concluida para "${banco.nomeBanco || 'banco selecionado'}".`,
      `Contas: ${Number(contas.total || 0)} (novas ${Number(contas.inseridas || 0)}, atualizadas ${Number(contas.atualizadas || 0)}).`,
      `Transacoes processadas: ${Number(trans.totalProcessadas || 0)}.`
    ];
    if (avisos.length) partes.push(`Avisos: ${avisos.length}.`);
    if (Number(contas.total || 0) === 0) partes.push('Nenhuma conta retornada para este banco no momento.');
    else if (Number(trans.totalProcessadas || 0) === 0) partes.push('Nenhuma transacao encontrada para este banco no periodo sincronizado.');
    setStatus(partes.join(' '), avisos.length > 0 || Boolean(avisoAtualizacaoPluggy));
  } catch (e) {
    setStatus(`Falha ao sincronizar o banco selecionado: ${e.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function consultarExtratoComSenha() {
  const { banco, itemId } = obterItemIdBancoSelecionado();
  if (!banco) {
    ocultarSaldoEExtrato(
      estado.bancosCadastrados.length === 0
        ? 'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.'
        : 'Selecione um banco cadastrado para consultar saldo e extrato.',
      estado.bancosCadastrados.length === 0
        ? 'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.'
        : 'Selecione um banco para consultar o extrato.'
    );
    return setStatus(estado.bancosCadastrados.length === 0 ? 'Cadastre um banco para consultar o extrato.' : 'Selecione um banco antes de consultar o extrato.', true);
  }
  if (!itemId) return setStatus('Banco selecionado sem itemId de conexao. Revise o cadastro do banco.', true);

  const senha = await window.pedirSenhaModal({
    titulo: 'Confirmar consulta',
    descricao: 'Digite sua senha para consultar saldo e extrato.',
    textoConfirmar: 'Consultar'
  });
  if (!senha) { setStatus('Consulta cancelada. A senha nao foi informada.'); return; }

  const btn = el('botaoConsultarExtrato');
  btn.disabled = true;
  setStatus(`Validando senha e consultando dados do banco "${banco.nomeBanco || 'selecionado'}"...`);
  try {
    const headersSenha = { 'x-confirm-password': senha };
    const qs = `?itemId=${encodeURIComponent(itemId)}`;
    const [contas, transacoes] = await Promise.all([
      api(`/api/contas${qs}`, { headers: headersSenha }),
      api(`/api/transacoes${qs}`, { headers: headersSenha }),
    ]);
    estado.saldoVisivel = true;
    estado.transacoesCarregadas = Array.isArray(transacoes) ? transacoes : [];
    renderizarContas(contas);
    aplicarFiltrosLocais();
    const msgBase = `Consulta realizada com sucesso para "${banco.nomeBanco || 'banco selecionado'}".`;
    if (estado.transacoesCarregadas.length === 0) {
      setStatus(`${msgBase} Nenhuma transacao encontrada. Se necessario, clique em "Sincronizar banco selecionado" e consulte novamente.`);
    } else {
      setStatus(msgBase);
    }
  } catch (e) {
    ocultarSaldoEExtrato(
      'Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".',
      'Extrato oculto. Confirme sua senha para consultar.'
    );
    setStatus(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

function limparFiltros() {
  ['filtroConta','filtroTipoConta','filtroCategoria','filtroDataDe','filtroDataAte'].forEach(id => { const n=el(id); if(n) n.value=''; });
  if (estado.saldoVisivel) aplicarFiltrosLocais();
  else ocultarSaldoEExtrato(
    estado.bancoSelecionadoId ? 'Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".' : (estado.bancosCadastrados.length === 0 ? 'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.' : 'Selecione um banco cadastrado para consultar saldo e extrato.'),
    estado.bancoSelecionadoId ? 'Extrato oculto. Confirme sua senha para consultar.' : (estado.bancosCadastrados.length === 0 ? 'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.' : 'Selecione um banco para consultar o extrato.')
  );
}

function onTrocarBanco() {
  estado.bancoSelecionadoId = String(el('filtroBanco')?.value || '');
  ocultarSaldoEExtrato(
    estado.bancoSelecionadoId ? 'Saldo oculto. Confirme sua senha e clique em "Consultar saldo e extrato".' : (estado.bancosCadastrados.length === 0 ? 'Nenhum banco cadastrado. Acesse a tela de Cadastro para cadastrar um banco.' : 'Selecione um banco cadastrado para consultar saldo e extrato.'),
    estado.bancoSelecionadoId ? 'Extrato oculto. Confirme sua senha para consultar.' : (estado.bancosCadastrados.length === 0 ? 'Nenhum banco cadastrado. Cadastre um banco para consultar o extrato.' : 'Selecione um banco para consultar o extrato.')
  );
  const banco = obterBancoSelecionado();
  atualizarLogoBancoTopo(banco);
  if (banco) setStatusBancos(`Banco selecionado: ${banco.nomeBanco || 'Banco'}. Confirme a senha para consultar.`);
  else if (estado.bancosCadastrados.length > 0) setStatusBancos('Selecione um banco para consultar saldo e extrato.');
  setStatus('Troca de banco aplicada. Consulte novamente para exibir o extrato deste banco.');
}

async function hardRefreshSeguro() {
  ocultarSaldoEExtrato();
  ['filtroConta','filtroTipoConta','filtroCategoria','filtroDataDe','filtroDataAte','filtroBanco'].forEach(id => { const n=el(id); if(n) n.value=''; });
  setStatus('Limpando dados da tela...');
  try {
    if ('caches' in window) { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); }
    if ('serviceWorker' in navigator) { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.unregister())); }
  } catch (_) {}
  const url = new URL(window.location.href);
  url.searchParams.set('_hr', Date.now().toString());
  window.location.replace(url.toString());
}

async function sair(evento) {
  if (evento && typeof evento.preventDefault === 'function') evento.preventDefault();
  const token = getSessaoToken();
  try { sessionStorage.removeItem(CHAVE_SESSAO); localStorage.removeItem(CHAVE_SESSAO); } catch (_) {}
  limparSessaoLocal();
  ocultarSaldoEExtrato();
  try {
    if (token) {
      const ctrl = new AbortController();
      const timer = setTimeout(function () { ctrl.abort(); }, 1500);
      await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-session-token': token }, keepalive: true, signal: ctrl.signal }).catch(function () {}).finally(function () { clearTimeout(timer); });
    }
  } catch (_) {}
  window.location.replace('/login.html');
}

async function garantirAutenticacao() {
  const token = getSessaoToken();
  if (!token) { window.location.replace('/login.html'); return false; }
  try {
    const st = await api('/api/auth/status');
    if (!st.sessaoValida) { limparSessaoLocal(); window.location.replace('/login.html'); return false; }
    return true;
  } catch (_) {
    limparSessaoLocal(); window.location.replace('/login.html'); return false;
  }
}

function configurarEventos() {
  const btnSync = el('botaoSincronizarBanco');
  if (btnSync) btnSync.addEventListener('click', sincronizarBancoSelecionado);
  el('botaoConsultarExtrato').addEventListener('click', consultarExtratoComSenha);
  el('botaoExportarExtratoCsv')?.addEventListener('click', exportarExtratoCsv);
  el('botaoLimparFiltros').addEventListener('click', limparFiltros);
  el('botaoHardRefresh').addEventListener('click', hardRefreshSeguro);
  const btnSair = el('botaoSair'); if (btnSair && !btnSair.__sairBound) { btnSair.__sairBound = true; btnSair.addEventListener('click', sair); }
  el('filtroBanco').addEventListener('change', onTrocarBanco);
  ['filtroDataDe','filtroDataAte'].forEach(id => el(id).addEventListener('input', e => { e.target.value = mascararDataBr(e.target.value); }));
}

(async function iniciar() {
  if (!el('botaoConsultarExtrato')) return;
  configurarEventos();
  const ok = await garantirAutenticacao();
  if (!ok) return;
  ocultarSaldoEExtrato();
  await carregarBancosCadastrados();
})();
