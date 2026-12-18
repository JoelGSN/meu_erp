(function () {
  const el = (id) => document.getElementById(id);
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  let salvando = false;

  function somenteDigitos(v) { return String(v || '').replace(/\D/g, ''); }
  function normalizarCnpj(v) { return String(v || '').trim().toUpperCase().replace(/[.\-/\s]/g, ''); }

  function mascarar(valor, tipo) {
    if (tipo === 'cnpj') {
      const cnpj = normalizarCnpj(valor).replace(/[^A-Z0-9]/g, '').slice(0, 14);
      return cnpj.slice(0, 2) + (cnpj.length > 2 ? `.${cnpj.slice(2, 5)}` : '')
        + (cnpj.length > 5 ? `.${cnpj.slice(5, 8)}` : '')
        + (cnpj.length > 8 ? `/${cnpj.slice(8, 12)}` : '')
        + (cnpj.length > 12 ? `-${cnpj.slice(12, 14)}` : '');
    }
    const d = somenteDigitos(valor).slice(0, tipo === 'cpf' ? 11 : 8);
    if (tipo === 'cpf') return d.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2');
    return d.replace(/^(\d{5})(\d)/, '$1-$2');
  }

  function definirStatus(msg, erro = false) {
    const s = el('statusCliente');
    s.textContent = msg || '';
    s.classList.toggle('status-erro', Boolean(erro));
  }

  async function api(caminho, opcoes = {}) {
    const headers = { ...(opcoes.headers || {}) };
    if (opcoes.body) headers['Content-Type'] = 'application/json';
    const token = sessionStorage.getItem(CHAVE_SESSAO) || '';
    if (token) headers['x-session-token'] = token;
    const resp = await fetch(caminho, { ...opcoes, headers });
    const dados = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) window.location.replace('/login.html');
      throw new Error(dados.error || 'Não foi possível concluir a operação.');
    }
    return dados;
  }

  function alternarTipo() {
    const pj = el('tipoPessoa').value === 'J';
    el('camposJuridica').hidden = !pj;
    el('camposJuridica').disabled = !pj;
    el('camposFisica').hidden = pj;
    el('camposFisica').disabled = pj;
  }

  function limparFormulario() {
    el('formCliente').reset();
    el('clienteId').value = '';
    el('tituloFormulario').textContent = 'Novo cliente';
    el('tipoPessoa').value = 'J';
    el('clienteAtivo').checked = true;
    alternarTipo();
    definirStatus('');
  }

  function preencherFormulario(c) {
    el('clienteId').value = c.id;
    el('tituloFormulario').textContent = `Editando ${c.codigoFormatado || ''}`;
    el('tipoPessoa').value = c.tipoPessoa;
    alternarTipo();
    el('cnpj').value = c.cnpj ? mascarar(c.cnpj, 'cnpj') : '';
    el('cpf').value = c.cpf ? mascarar(c.cpf, 'cpf') : '';
    el('razaoSocial').value = c.razaoSocial || '';
    el('nomeFantasia').value = c.nomeFantasia || '';
    el('situacaoCadastral').value = c.situacaoCadastral || '';
    el('inscricaoEstadual').value = c.inscricaoEstadual || '';
    el('nomeCompleto').value = c.nomeCompleto || '';
    el('nomeSistema').value = c.nomeSistema || '';
    el('telefone').value = c.telefone || '';
    el('email').value = c.email || '';
    el('cep').value = c.cep ? mascarar(c.cep, 'cep') : '';
    el('logradouro').value = c.logradouro || '';
    el('numero').value = c.numero || '';
    el('complemento').value = c.complemento || '';
    el('bairro').value = c.bairro || '';
    el('municipio').value = c.municipio || '';
    el('uf').value = c.uf || '';
    el('observacoes').value = c.observacoes || '';
    el('clienteAtivo').checked = Boolean(c.ativo);
  }

  function criarCelula(txt) {
    const td = document.createElement('td');
    td.textContent = txt ?? '';
    return td;
  }

  async function carregarLista() {
    const params = new URLSearchParams();
    const q = el('buscaCliente').value.trim();
    const tipo = el('filtroTipo').value;
    const status = el('filtroStatus').value;
    if (q) params.set('q', q);
    if (tipo) params.set('tipo', tipo);
    if (status) params.set('status', status);

    const { clientes } = await api(`/api/clientes?${params.toString()}`);
    const tbody = el('tbodyClientes');
    if (!clientes.length) {
      const tr = document.createElement('tr');
      const td = criarCelula('Nenhum cliente encontrado.');
      td.colSpan = 7;
      tr.appendChild(td);
      tbody.replaceChildren(tr);
      return;
    }

    const linhas = clientes.map((c) => {
      const tr = document.createElement('tr');
      const doc = c.tipoPessoa === 'F' ? mascarar(c.cpf || '', 'cpf') : mascarar(c.cnpj || '', 'cnpj');
      tr.append(
        criarCelula(c.codigoFormatado || `CLI${String(c.codigo).padStart(6, '0')}`),
        criarCelula(c.nomeSistema),
        criarCelula(c.tipoPessoa === 'F' ? 'PF' : 'PJ'),
        criarCelula(doc),
        criarCelula(c.telefone || '—'),
        criarCelula(c.ativo ? 'Ativo' : 'Inativo')
      );
      const tdAcoes = document.createElement('td');
      const btnEditar = document.createElement('button');
      btnEditar.type = 'button';
      btnEditar.className = 'sec';
      btnEditar.textContent = 'Editar';
      btnEditar.addEventListener('click', async () => {
        try {
          const { cliente } = await api(`/api/clientes/${encodeURIComponent(c.id)}`);
          preencherFormulario(cliente);
        } catch (err) { definirStatus(err.message, true); }
      });
      tdAcoes.appendChild(btnEditar);
      tr.appendChild(tdAcoes);
      return tr;
    });
    tbody.replaceChildren(...linhas);
  }

  el('tipoPessoa').addEventListener('change', alternarTipo);
  el('cpf').addEventListener('input', () => { el('cpf').value = mascarar(el('cpf').value, 'cpf'); });
  el('cnpj').addEventListener('input', () => { el('cnpj').value = mascarar(el('cnpj').value, 'cnpj'); });
  el('cep').addEventListener('input', () => { el('cep').value = mascarar(el('cep').value, 'cep'); });
  el('btnNovoCliente').addEventListener('click', limparFormulario);
  el('btnLimparCliente').addEventListener('click', limparFormulario);
  el('btnCancelarCliente').addEventListener('click', limparFormulario);
  el('buscaCliente').addEventListener('input', () => carregarLista().catch((e) => definirStatus(e.message, true)));
  el('filtroTipo').addEventListener('change', () => carregarLista().catch((e) => definirStatus(e.message, true)));
  el('filtroStatus').addEventListener('change', () => carregarLista().catch((e) => definirStatus(e.message, true)));

  el('btnConsultarCnpj').addEventListener('click', async () => {
    definirStatus('Consultando CNPJ...');
    try {
      const { dados } = await api('/api/clientes/consulta-cnpj', {
        method: 'POST',
        body: JSON.stringify({ cnpj: el('cnpj').value }),
      });
      const camposPreenchidos = ['razaoSocial', 'nomeFantasia', 'logradouro', 'municipio'].some((id) => el(id).value.trim());
      if (camposPreenchidos && !window.confirm('Alguns campos já estão preenchidos. Deseja sobrescrever com os dados consultados?')) {
        definirStatus('Consulta concluída sem sobrescrever campos existentes.');
        return;
      }
      if (dados.razaoSocial) el('razaoSocial').value = dados.razaoSocial;
      if (dados.nomeFantasia) el('nomeFantasia').value = dados.nomeFantasia;
      if (dados.situacaoCadastral) el('situacaoCadastral').value = dados.situacaoCadastral;
      if (dados.telefone) el('telefone').value = dados.telefone;
      if (dados.email) el('email').value = dados.email;
      if (dados.cep) el('cep').value = mascarar(dados.cep, 'cep');
      if (dados.logradouro) el('logradouro').value = dados.logradouro;
      if (dados.numero) el('numero').value = dados.numero;
      if (dados.complemento) el('complemento').value = dados.complemento;
      if (dados.bairro) el('bairro').value = dados.bairro;
      if (dados.municipio) el('municipio').value = dados.municipio;
      if (dados.uf) el('uf').value = dados.uf;
      if (!el('nomeSistema').value.trim()) el('nomeSistema').value = dados.nomeFantasia || dados.razaoSocial || '';
      definirStatus('Dados do CNPJ carregados.');
    } catch (err) {
      definirStatus(err.message, true);
    }
  });

  el('formCliente').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (salvando) return;
    salvando = true;
    el('btnSalvarCliente').disabled = true;
    definirStatus('Salvando cliente...');
    try {
      const id = el('clienteId').value.trim();
      const tipoPessoa = el('tipoPessoa').value;
      const body = {
        tipoPessoa,
        documento: tipoPessoa === 'F' ? el('cpf').value : el('cnpj').value,
        nomeCompleto: el('nomeCompleto').value,
        razaoSocial: el('razaoSocial').value,
        nomeFantasia: el('nomeFantasia').value,
        situacaoCadastral: el('situacaoCadastral').value,
        inscricaoEstadual: el('inscricaoEstadual').value,
        nomeSistema: el('nomeSistema').value,
        telefone: el('telefone').value,
        email: el('email').value,
        cep: el('cep').value,
        logradouro: el('logradouro').value,
        numero: el('numero').value,
        complemento: el('complemento').value,
        bairro: el('bairro').value,
        municipio: el('municipio').value,
        uf: el('uf').value,
        observacoes: el('observacoes').value,
        ativo: el('clienteAtivo').checked,
      };
      const res = await api(id ? `/api/clientes/${encodeURIComponent(id)}` : '/api/clientes', {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(body),
      });
      definirStatus(`Cliente ${res.cliente.codigoFormatado} salvo com sucesso.`);
      limparFormulario();
      await carregarLista();
    } catch (err) {
      definirStatus(err.message, true);
    } finally {
      salvando = false;
      el('btnSalvarCliente').disabled = false;
    }
  });

  alternarTipo();
  carregarLista().catch((e) => definirStatus(e.message, true));
})();
