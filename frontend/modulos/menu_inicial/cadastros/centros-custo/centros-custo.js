(function () {
  const $ = (id) => document.getElementById(id);
  const token = () => sessionStorage.getItem('api_banco_sessao_token') || '';
  const endpoint = '/api/cadastros/centros-custo';
  let centers = [];

  function cloneTemplate(id) {
    return $(id).content.cloneNode(true);
  }

  function setText(root, field, value) {
    root.querySelector(`[data-field="${field}"]`).textContent = value ?? '';
  }

  function showMessage(message, isError = false) {
    $('statusCentro').textContent = message || '';
    $('statusCentro').classList.toggle('erro', isError);
  }

  async function api(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-session-token': token(),
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(data.error || 'Falha na operação.');
    return data;
  }

  function fillParentOptions(selectedId = '') {
    const select = $('centroPai');
    const options = cloneTemplate('templateOpcaoCentro');
    const firstOption = options.querySelector('option');
    firstOption.value = '';
    firstOption.textContent = 'Nenhum (principal)';

    for (const center of centers) {
      if (center.status !== 'ATIVO' || center.id === $('centroId').value) continue;
      const option = cloneTemplate('templateOpcaoCentro').querySelector('option');
      option.value = center.id;
      option.textContent = `${center.codigo} — ${center.nome}`;
      options.append(option);
    }

    select.replaceChildren(options);
    select.value = selectedId;
  }

  function createCenterRow(center) {
    const row = cloneTemplate('templateCentro').querySelector('tr');
    setText(row, 'codigo', center.codigo);
    setText(row, 'nome', center.nome);
    setText(row, 'departamento', center.departamento || '—');
    setText(row, 'responsavel', center.responsavel || '—');
    setText(row, 'superior', center.centro_custo_pai || '—');
    setText(row, 'status', center.status === 'ATIVO' ? 'Ativo' : 'Inativo');

    row.querySelector('[data-action="detalhe"]').addEventListener('click', () => showDetails(center.id));
    row.querySelector('[data-action="editar"]').addEventListener('click', () => editCenter(center.id));

    const statusButton = row.querySelector('[data-action="status"]');
    statusButton.textContent = center.status === 'ATIVO' ? 'Inativar' : 'Ativar';
    statusButton.addEventListener('click', () => changeStatus(center.id));
    return row;
  }

  function renderCenters() {
    const tableBody = $('tbodyCentros');
    if (!centers.length) {
      const emptyRow = cloneTemplate('templateLinhaVaziaCentro');
      emptyRow.querySelector('td').textContent = 'Nenhum centro de custo encontrado.';
      tableBody.replaceChildren(emptyRow);
      return;
    }
    tableBody.replaceChildren(...centers.map(createCenterRow));
  }

  async function loadCenters() {
    try {
      const params = new URLSearchParams();
      const query = $('buscaCentro').value.trim();
      const status = $('filtroStatusCentro').value;
      if (query) params.set('q', query);
      if (status) params.set('status', status);

      const response = await api(`${endpoint}?${params}`);
      centers = response.centros;
      renderCenters();
      fillParentOptions($('centroPai').value);
    } catch (error) {
      showMessage(error.message, true);
    }
  }

  function clearForm() {
    $('formCentro').reset();
    $('centroId').value = '';
    $('centroCodigo').value = 'Gerado automaticamente ao salvar';
    $('tituloCentro').textContent = 'Novo centro de custo';
    $('btnCancelarCentro').hidden = true;
    fillParentOptions();
  }

  async function editCenter(id) {
    const center = centers.find((item) => item.id === id);
    if (!center) return;

    $('centroId').value = center.id;
    $('centroCodigo').value = center.codigo;
    $('centroNome').value = center.nome;
    $('centroDescricao').value = center.descricao || '';
    $('centroDepartamento').value = center.departamento || '';
    $('centroResponsavel').value = center.responsavel || '';
    $('centroObservacoes').value = center.observacoes || '';
    $('tituloCentro').textContent = 'Editar centro de custo';
    $('btnCancelarCentro').hidden = false;
    await loadCenters();
    $('centroPai').value = center.centro_custo_pai_id || '';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function changeStatus(id) {
    const center = centers.find((item) => item.id === id);
    try {
      const status = center.status === 'ATIVO' ? 'INATIVO' : 'ATIVO';
      await api(`${endpoint}/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status })
      });
      showMessage('Situação atualizada.');
      await loadCenters();
    } catch (error) {
      showMessage(error.message, true);
    }
  }

  function showDetails(id) {
    const center = centers.find((item) => item.id === id);
    const details = cloneTemplate('templateDetalheCentro');
    setText(details, 'titulo', `${center.codigo} — ${center.nome}`);
    setText(details, 'descricao', center.descricao || '—');
    setText(details, 'departamento', center.departamento || '—');
    setText(details, 'responsavel', center.responsavel || '—');
    setText(details, 'superior', center.centro_custo_pai || '—');
    setText(details, 'status', center.status === 'ATIVO' ? 'Ativo' : 'Inativo');
    setText(details, 'observacoes', center.observacoes || '—');
    setText(
      details,
      'subdivisoes',
      centers.filter((item) => item.centro_custo_pai_id === center.id)
        .map((item) => item.nome).join(', ') || '—'
    );
    $('conteudoDetalheCentro').replaceChildren(details);
    $('detalheCentro').showModal();
  }

  $('formCentro').addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = $('centroId').value;
    const body = {
      nome: $('centroNome').value,
      descricao: $('centroDescricao').value,
      departamento: $('centroDepartamento').value,
      responsavel: $('centroResponsavel').value,
      centroCustoPaiId: $('centroPai').value,
      observacoes: $('centroObservacoes').value
    };

    try {
      await api(id ? `${endpoint}/${encodeURIComponent(id)}` : endpoint, {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(body)
      });
      showMessage('Centro de custo salvo.');
      clearForm();
      await loadCenters();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  $('btnCancelarCentro').addEventListener('click', clearForm);
  $('btnBuscarCentro').addEventListener('click', loadCenters);
  $('buscaCentro').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      loadCenters();
    }
  });
  $('filtroStatusCentro').addEventListener('change', loadCenters);
  $('fecharDetalheCentro').addEventListener('click', () => $('detalheCentro').close());

  if (!token()) {
    location.replace('/login.html');
    return;
  }
  loadCenters();
})();
