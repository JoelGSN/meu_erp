const SELETOR = (id) => document.getElementById(id);
const CHAVE_SESSAO = 'api_banco_sessao_token';
let buscaAtual = 0;

function somenteDigitos(valor) { return String(valor || '').replace(/\D/g, ''); }
function normalizarCnpj(valor) { return String(valor || '').trim().toUpperCase().replace(/[.\-/\s]/g, ''); }

function validarCpf(valor) {
  const cpf = somenteDigitos(valor);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  const calcular = (base, peso) => {
    const soma = [...base].reduce((total, digito, indice) => total + Number(digito) * (peso - indice), 0);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return calcular(cpf.slice(0, 9), 10) === Number(cpf[9]) && calcular(cpf.slice(0, 10), 11) === Number(cpf[10]);
}

function validarCnpj(valor) {
  const cnpj = normalizarCnpj(valor);
  if (!/^[A-Z0-9]{12}\d{2}$/.test(cnpj) || /^(.)\1{13}$/.test(cnpj)) return false;
  const digito = (base, pesos) => {
    const soma = [...base].reduce((total, caractere, indice) => total + (caractere.charCodeAt(0) - 48) * pesos[indice], 0);
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  const primeiro = digito(cnpj.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const segundo = digito(cnpj.slice(0, 12) + primeiro, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return primeiro === Number(cnpj[12]) && segundo === Number(cnpj[13]);
}

function mascarar(valor, tipo) {
  if (tipo === 'cnpj') {
    const cnpj = normalizarCnpj(valor).replace(/[^A-Z0-9]/g, '').slice(0, 14);
    return cnpj.slice(0, 2) + (cnpj.length > 2 ? `.${cnpj.slice(2, 5)}` : '')
      + (cnpj.length > 5 ? `.${cnpj.slice(5, 8)}` : '')
      + (cnpj.length > 8 ? `/${cnpj.slice(8, 12)}` : '')
      + (cnpj.length > 12 ? `-${cnpj.slice(12, 14)}` : '');
  }
  const digitos = somenteDigitos(valor).slice(0, tipo === 'cpf' ? 11 : 8);
  if (tipo === 'cpf') return digitos.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2');
  return digitos.replace(/^(\d{5})(\d)/, '$1-$2');
}

function definirStatus(mensagem, erro = false) {
  const status = SELETOR('statusFornecedor');
  status.textContent = mensagem || '';
  status.classList.toggle('status-erro', erro);
}

function obterToken() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }

async function api(caminho, opcoes = {}) {
  const headers = { ...(opcoes.headers || {}) };
  if (opcoes.body) headers['Content-Type'] = 'application/json';
  const token = obterToken();
  if (token) headers['x-session-token'] = token;
  const resposta = await fetch(caminho, { ...opcoes, headers });
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) {
    if (resposta.status === 401) {
      sessionStorage.removeItem(CHAVE_SESSAO);
      localStorage.removeItem(CHAVE_SESSAO);
      window.location.replace('/login.html');
    }
    throw new Error(dados.error || 'Não foi possível concluir a operação.');
  }
  return dados;
}

function alternarTipo() {
  const pessoaJuridica = SELETOR('tipoPessoa').value === 'J';
  const cnpj = SELETOR('camposJuridica');
  const cpf = SELETOR('camposFisica');
  cnpj.hidden = !pessoaJuridica;
  cnpj.disabled = !pessoaJuridica;
  cpf.hidden = pessoaJuridica;
  cpf.disabled = pessoaJuridica;
  if (pessoaJuridica) SELETOR('cnpj').focus();
}

function formatarDocumento(tipo) {
  const campo = SELETOR(tipo);
  campo.value = mascarar(campo.value, tipo);
}

function escapar(valor) {
  return String(valor ?? '').replace(/[&<>"']/g, (caractere) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[caractere]);
}

function renderizarFornecedores(lista) {
  const corpo = SELETOR('tbodyFornecedores');
  const contador = SELETOR('contadorFornecedores');
  contador.textContent = `${lista.length} fornecedor${lista.length === 1 ? '' : 'es'}`;
  if (!lista.length) {
    corpo.innerHTML = '<tr><td colspan="7" class="estado-vazio">Nenhum fornecedor encontrado.</td></tr>';
    return;
  }
  corpo.innerHTML = lista.map((item) => {
    const documento = item.tipoPessoa === 'F' ? mascarar(item.cpf, 'cpf') : mascarar(item.cnpj, 'cnpj');
    const nomeLegal = item.tipoPessoa === 'F' ? item.nomeCompleto : item.razaoSocial;
    const tipo = item.tipoPessoa === 'F' ? 'Pessoa Física' : 'Pessoa Jurídica';
    return `<tr>
      <td>${escapar(item.codigo)}</td>
      <td><span class="tipo-fornecedor">${tipo}</span></td>
      <td>${escapar(documento)}</td>
      <td>${escapar(item.nomeSistema)}</td>
      <td>${escapar(nomeLegal || '—')}</td>
      <td>${escapar(item.situacaoCadastral || '—')}</td>
      <td><div class="acoes-fornecedor">
        <button type="button" class="sec btn-editar-fornecedor" data-id="${escapar(item.id)}">Editar</button>
        <button type="button" class="sec btn-imprimir-fornecedor" data-id="${escapar(item.id)}" title="Imprimir ou exportar ficha em PDF" aria-label="Imprimir ficha de ${escapar(item.nomeSistema)}">PDF</button>
      </div></td>
    </tr>`;
  }).join('');
}

async function carregarFornecedores() {
  const chamada = ++buscaAtual;
  const parametros = new URLSearchParams();
  const q = SELETOR('buscaFornecedor').value.trim();
  const tipo = SELETOR('filtroTipo').value;
  if (q) parametros.set('q', q);
  if (tipo) parametros.set('tipo', tipo);
  try {
    const resultado = await api('/api/fornecedores' + (parametros.size ? `?${parametros}` : ''));
    if (chamada === buscaAtual) renderizarFornecedores(resultado.fornecedores || []);
  } catch (erro) {
    if (chamada === buscaAtual) {
      SELETOR('tbodyFornecedores').innerHTML = `<tr><td colspan="7" class="estado-vazio">${escapar(erro.message)}</td></tr>`;
      SELETOR('contadorFornecedores').textContent = '';
    }
  }
}

function valorCampo(id) { return SELETOR(id).value.trim(); }

function coletarFornecedor() {
  const tipoPessoa = SELETOR('tipoPessoa').value;
  return {
    tipoPessoa,
    documento: tipoPessoa === 'F' ? somenteDigitos(valorCampo('cpf')) : normalizarCnpj(valorCampo('cnpj')),
    nomeSistema: valorCampo('nomeSistema'),
    razaoSocial: valorCampo('razaoSocial'),
    nomeFantasia: valorCampo('nomeFantasia'),
    nomeCompleto: valorCampo('nomeCompleto'),
    situacaoCadastral: valorCampo('situacaoCadastral'),
    inscricaoEstadual: valorCampo('inscricaoEstadual'),
    telefone: valorCampo('telefone'),
    email: valorCampo('email'),
    cep: somenteDigitos(valorCampo('cep')),
    logradouro: valorCampo('logradouro'),
    numero: valorCampo('numero'),
    complemento: valorCampo('complemento'),
    bairro: valorCampo('bairro'),
    municipio: valorCampo('municipio'),
    uf: valorCampo('uf').toUpperCase(),
    ativo: SELETOR('fornecedorAtivo').checked ? 1 : 0,
  };
}

function limparFormulario() {
  SELETOR('formFornecedor').reset();
  SELETOR('fornecedorId').value = '';
  SELETOR('tituloFormulario').textContent = 'Novo fornecedor';
  SELETOR('btnSalvarFornecedor').textContent = 'Salvar Fornecedor';
  SELETOR('fornecedorAtivo').checked = true;
  alternarTipo();
  definirStatus('');
}

async function salvarFornecedor(evento) {
  evento.preventDefault();
  if (!SELETOR('formFornecedor').reportValidity()) return;
  const dados = coletarFornecedor();
  if (dados.tipoPessoa === 'F' && !validarCpf(dados.documento)) {
    definirStatus('Informe um CPF válido.', true);
    SELETOR('cpf').focus();
    return;
  }
  if (dados.tipoPessoa === 'J' && !validarCnpj(dados.documento)) {
    definirStatus('Informe um CNPJ válido.', true);
    SELETOR('cnpj').focus();
    return;
  }

  const id = SELETOR('fornecedorId').value;
  const botao = SELETOR('btnSalvarFornecedor');
  botao.disabled = true;
  definirStatus('Salvando fornecedor...');
  try {
    await api(id ? `/api/fornecedores/${encodeURIComponent(id)}` : '/api/fornecedores', {
      method: id ? 'PUT' : 'POST', body: JSON.stringify(dados),
    });
    limparFormulario();
    definirStatus(id ? 'Fornecedor atualizado com sucesso.' : 'Fornecedor cadastrado com sucesso.');
    await carregarFornecedores();
  } catch (erro) {
    definirStatus(erro.message, true);
  } finally {
    botao.disabled = false;
  }
}

async function consultarCnpj() {
  const documento = normalizarCnpj(valorCampo('cnpj'));
  if (!validarCnpj(documento)) {
    definirStatus('Informe um CNPJ válido antes de consultar.', true);
    SELETOR('cnpj').focus();
    return;
  }
  const botao = SELETOR('btnConsultarCnpj');
  botao.disabled = true;
  botao.textContent = 'Consultando...';
  definirStatus('Consultando a fonte pública de dados cadastrais...');
  try {
    const resposta = await api('/api/fornecedores/consulta-cnpj', {
      method: 'POST', body: JSON.stringify({ cnpj: documento }),
    });
    const dados = resposta.dados || {};
    const campos = {
      razaoSocial: 'razaoSocial', nomeFantasia: 'nomeFantasia', situacaoCadastral: 'situacaoCadastral',
      inscricaoEstadual: 'inscricaoEstadual', telefone: 'telefone', email: 'email', cep: 'cep',
      logradouro: 'logradouro', numero: 'numero', complemento: 'complemento', bairro: 'bairro',
      municipio: 'municipio', uf: 'uf',
    };
    for (const [origem, destino] of Object.entries(campos)) {
      if (dados[origem] !== null && dados[origem] !== undefined && String(dados[origem]).trim() !== '') {
        SELETOR(destino).value = destino === 'cep' ? mascarar(dados[origem], 'cep') : String(dados[origem]);
      }
    }
    definirStatus('Consulta concluída. Confira os dados e preencha o Nome no Meu Sistema antes de salvar.');
  } catch (erro) {
    definirStatus(`${erro.message} O cadastro manual continua disponível.`, true);
  } finally {
    botao.disabled = false;
    botao.textContent = 'Consultar CNPJ';
  }
}

async function editarFornecedor(id) {
  try {
    const resposta = await api(`/api/fornecedores/${encodeURIComponent(id)}`);
    const item = resposta.fornecedor;
    SELETOR('tipoPessoa').value = item.tipoPessoa;
    alternarTipo();
    SELETOR('fornecedorId').value = item.id;
    SELETOR('tituloFormulario').textContent = 'Editar fornecedor';
    SELETOR('btnSalvarFornecedor').textContent = 'Salvar Alterações';
    SELETOR('cnpj').value = item.cnpj ? mascarar(item.cnpj, 'cnpj') : '';
    SELETOR('cpf').value = item.cpf ? mascarar(item.cpf, 'cpf') : '';
    SELETOR('nomeSistema').value = item.nomeSistema || '';
    SELETOR('fornecedorAtivo').checked = item.ativo !== false;
    SELETOR('razaoSocial').value = item.razaoSocial || '';
    SELETOR('nomeFantasia').value = item.nomeFantasia || '';
    SELETOR('nomeCompleto').value = item.nomeCompleto || '';
    SELETOR('situacaoCadastral').value = item.situacaoCadastral || '';
    SELETOR('inscricaoEstadual').value = item.inscricaoEstadual || '';
    SELETOR('telefone').value = item.telefone || '';
    SELETOR('email').value = item.email || '';
    SELETOR('cep').value = item.cep ? mascarar(item.cep, 'cep') : '';
    SELETOR('logradouro').value = item.logradouro || '';
    SELETOR('numero').value = item.numero || '';
    SELETOR('complemento').value = item.complemento || '';
    SELETOR('bairro').value = item.bairro || '';
    SELETOR('municipio').value = item.municipio || '';
    SELETOR('uf').value = item.uf || '';
    definirStatus('Editando fornecedor existente.');
    SELETOR('nomeSistema').focus();
    SELETOR('formFornecedor').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (erro) { definirStatus(erro.message, true); }
}

function dataLegivel(valor) {
  if (!valor) return '—';
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? '—' : data.toLocaleString('pt-BR');
}

function prepararFichaImpressao(item) {
  const pessoaFisica = item.tipoPessoa === 'F';
  const tipoDocumento = pessoaFisica ? 'CPF' : 'CNPJ';
  const documento = pessoaFisica ? mascarar(item.cpf, 'cpf') : mascarar(item.cnpj, 'cnpj');
  const nomeLegal = pessoaFisica ? item.nomeCompleto : item.razaoSocial;
  const endereco = [item.logradouro, item.numero, item.complemento, item.bairro, item.municipio, item.uf, item.cep ? mascarar(item.cep, 'cep') : '']
    .filter(Boolean).join(', ');
  const campos = [
    ['Código do fornecedor', item.codigo],
    ['Tipo de pessoa', pessoaFisica ? 'Pessoa Física' : 'Pessoa Jurídica'],
    [tipoDocumento, documento],
    ['Nome no Meu Sistema', item.nomeSistema],
    [pessoaFisica ? 'Nome completo' : 'Razão Social', nomeLegal],
    ...(!pessoaFisica ? [['Nome Fantasia', item.nomeFantasia], ['Situação cadastral', item.situacaoCadastral], ['Inscrição Estadual', item.inscricaoEstadual]] : []),
    ['Telefone', item.telefone],
    ['E-mail', item.email],
    ['Endereço', endereco],
    ['Cadastrado em', dataLegivel(item.criadoEm)],
    ['Atualizado em', dataLegivel(item.atualizadoEm)],
    ['Ficha emitida em', new Date().toLocaleString('pt-BR')],
  ];
  SELETOR('fichaImpressao').innerHTML = `<article class="ficha-cartao">
    <header class="ficha-cabecalho">
      <div><span class="ficha-marca">CADASTRO DE FORNECEDORES</span><h1>Ficha cadastral</h1></div>
      <span class="ficha-tipo">${pessoaFisica ? 'PESSOA FÍSICA' : 'PESSOA JURÍDICA'}</span>
    </header>
    <div class="ficha-identidade">
      <span class="ficha-rotulo">NOME NO MEU SISTEMA</span>
      <strong>${escapar(item.nomeSistema || '—')}</strong>
      <span class="ficha-documento"><small>${tipoDocumento}</small>${escapar(documento || '—')}</span>
    </div>
    <div class="ficha-dados">${campos.map(([rotulo, valor]) => `<div class="ficha-campo"><span>${escapar(rotulo)}</span><strong>${escapar(valor || '—')}</strong></div>`).join('')}</div>
    <footer>Documento interno para conferência e consulta. Não substitui comprovante oficial da Receita Federal nem documento de identidade.</footer>
  </article>`;
}

async function imprimirFornecedor(id, botao) {
  if (!id) return;
  if (botao) botao.disabled = true;
  definirStatus('Preparando ficha com os dados salvos...');
  try {
    const resposta = await api(`/api/fornecedores/${encodeURIComponent(id)}`);
    prepararFichaImpressao(resposta.fornecedor);
    definirStatus('Na janela de impressão, escolha “Salvar como PDF” para exportar.');
    window.print();
  } catch (erro) {
    definirStatus(erro.message, true);
  } finally {
    if (botao) botao.disabled = false;
  }
}

function configurar() {
  SELETOR('tipoPessoa').addEventListener('change', alternarTipo);
  SELETOR('cnpj').addEventListener('input', () => formatarDocumento('cnpj'));
  SELETOR('cpf').addEventListener('input', () => formatarDocumento('cpf'));
  SELETOR('cep').addEventListener('input', (evento) => { evento.target.value = mascarar(evento.target.value, 'cep'); });
  SELETOR('uf').addEventListener('input', (evento) => { evento.target.value = evento.target.value.replace(/[^a-z]/gi, '').slice(0, 2).toUpperCase(); });
  SELETOR('btnConsultarCnpj').addEventListener('click', consultarCnpj);
  SELETOR('formFornecedor').addEventListener('submit', salvarFornecedor);
  SELETOR('btnLimparFornecedor').addEventListener('click', limparFormulario);
  SELETOR('btnCancelarFornecedor').addEventListener('click', limparFormulario);
  SELETOR('buscaFornecedor').addEventListener('input', () => {
    clearTimeout(configurar.timerBusca);
    configurar.timerBusca = setTimeout(carregarFornecedores, 250);
  });
  SELETOR('filtroTipo').addEventListener('change', carregarFornecedores);
  SELETOR('tbodyFornecedores').addEventListener('click', (evento) => {
    const botaoEditar = evento.target.closest('.btn-editar-fornecedor');
    if (botaoEditar) { editarFornecedor(botaoEditar.dataset.id); return; }
    const botaoImprimir = evento.target.closest('.btn-imprimir-fornecedor');
    if (botaoImprimir) imprimirFornecedor(botaoImprimir.dataset.id, botaoImprimir);
  });
  alternarTipo();
  carregarFornecedores();
}

configurar();
