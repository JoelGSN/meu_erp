(function () {
  const $ = (id) => document.getElementById(id);
  const token = () => sessionStorage.getItem('api_banco_sessao_token') || '';
  const endpoint = '/api/cadastros/condicoes-pagamento';
  let conditions = [];
  let customDueDates = [];

  function cloneTemplate(id) {
    return $(id).content.cloneNode(true);
  }

  function setText(root, field, value) {
    root.querySelector(`[data-field="${field}"]`).textContent = value ?? '';
  }

  function showMessage(message, isError = false) {
    $('statusCondicao').textContent = message || '';
    $('statusCondicao').classList.toggle('erro', isError);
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

  function installmentCount() {
    return Math.max(1, Math.min(120, Number($('quantidadeParcelas').value) || 1));
  }

  function dueDates() {
    const count = installmentCount();
    const firstDue = Number($('primeiroVencimentoDias').value || 0);
    const interval = Number($('intervaloDias').value || 0);

    if ($('personalizarVencimentos').checked) {
      const inputs = [...$('vencimentosIndividuais').querySelectorAll('input')];
      return Array.from({ length: count }, (_, index) => {
        return Number(inputs[index]?.value ?? firstDue + index * interval);
      });
    }

    return Array.from({ length: count }, (_, index) => firstDue + index * interval);
  }

  function renderCustomDueDates(count) {
    const container = $('vencimentosIndividuais');
    const fragment = document.createDocumentFragment();

    customDueDates = Array.from({ length: count }, (_, index) => {
      const firstDue = Number($('primeiroVencimentoDias').value || 0);
      const interval = Number($('intervaloDias').value || 0);
      return customDueDates[index] ?? firstDue + index * interval;
    });

    customDueDates.forEach((value, index) => {
      const field = cloneTemplate('templateVencimentoIndividual');
      const label = field.querySelector('label');
      const input = field.querySelector('input');
      label.htmlFor = `vencimento${index}`;
      label.textContent = `Parcela ${index + 1} — dias após emissão da NF`;
      input.id = `vencimento${index}`;
      input.dataset.index = index;
      input.value = value;
      input.addEventListener('input', () => {
        customDueDates[index] = Number(input.value);
        renderDueDatePreview();
      });
      fragment.append(field);
    });

    container.replaceChildren(fragment);
  }

  function renderDueDatePreview() {
    const fragment = document.createDocumentFragment();
    dueDates().forEach((days, index) => {
      const row = cloneTemplate('templatePreviaVencimento');
      setText(row, 'parcela', index + 1);
      setText(row, 'dias', `${days} ${days === 1 ? 'dia' : 'dias'} após a emissão da NF`);
      fragment.append(row);
    });
    $('previaVencimentos').replaceChildren(fragment);
  }

  function updateDueDates() {
    if ($('personalizarVencimentos').checked) {
      renderCustomDueDates(installmentCount());
    } else {
      $('vencimentosIndividuais').replaceChildren();
    }
    renderDueDatePreview();
  }

  function createConditionRow(condition) {
    const row = cloneTemplate('templateCondicao').querySelector('tr');
    setText(row, 'codigo', condition.codigo);
    setText(row, 'nome', condition.nome);
    setText(row, 'tipo', condition.tipo === 'AVISTA' ? 'À vista' : 'A prazo');
    setText(row, 'parcelas', condition.quantidade_parcelas);
    setText(row, 'vencimentos', condition.vencimentosDias.map((days) => `${days}d`).join(' / '));
    setText(row, 'status', condition.status === 'ATIVA' ? 'Ativa' : 'Inativa');

    row.querySelector('[data-action="detalhe"]').addEventListener('click', () => showDetails(condition.id));
    row.querySelector('[data-action="editar"]').addEventListener('click', () => editCondition(condition.id));

    const statusButton = row.querySelector('[data-action="status"]');
    statusButton.textContent = condition.status === 'ATIVA' ? 'Inativar' : 'Ativar';
    statusButton.addEventListener('click', () => changeStatus(condition.id));
    return row;
  }

  function renderConditions() {
    const tableBody = $('tbodyCondicoes');
    if (!conditions.length) {
      const emptyRow = cloneTemplate('templateLinhaVaziaCondicao');
      emptyRow.querySelector('td').textContent = 'Nenhuma condição encontrada.';
      tableBody.replaceChildren(emptyRow);
      return;
    }
    tableBody.replaceChildren(...conditions.map(createConditionRow));
  }

  async function loadConditions() {
    try {
      const params = new URLSearchParams();
      const query = $('buscaCondicao').value.trim();
      const status = $('filtroStatusCondicao').value;
      if (query) params.set('q', query);
      if (status) params.set('status', status);
      const response = await api(`${endpoint}?${params}`);
      conditions = response.condicoes;
      renderConditions();
    } catch (error) {
      showMessage(error.message, true);
    }
  }

  function clearForm() {
    $('formCondicao').reset();
    $('condicaoId').value = '';
    $('condicaoCodigo').value = 'Gerado automaticamente ao salvar';
    $('tituloCondicao').textContent = 'Nova condição de pagamento';
    $('btnCancelarCondicao').hidden = true;
    customDueDates = [];
    updateDueDates();
  }

  function editCondition(id) {
    const condition = conditions.find((item) => item.id === id);
    if (!condition) return;

    $('condicaoId').value = condition.id;
    $('condicaoCodigo').value = condition.codigo;
    $('condicaoNome').value = condition.nome;
    $('condicaoDescricao').value = condition.descricao || '';
    $('condicaoTipo').value = condition.tipo;
    $('quantidadeParcelas').value = condition.quantidade_parcelas;
    $('intervaloDias').value = condition.intervalo_dias;
    $('primeiroVencimentoDias').value = condition.primeiro_vencimento_dias;
    $('condicaoObservacoes').value = condition.observacoes || '';
    $('personalizarVencimentos').checked = condition.vencimentosDias.some((days, index) => {
      return index > 0 && days !== condition.vencimentosDias[index - 1] + condition.intervalo_dias;
    });
    customDueDates = [...condition.vencimentosDias];
    $('tituloCondicao').textContent = 'Editar condição de pagamento';
    $('btnCancelarCondicao').hidden = false;
    updateDueDates();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function changeStatus(id) {
    const condition = conditions.find((item) => item.id === id);
    try {
      const status = condition.status === 'ATIVA' ? 'INATIVA' : 'ATIVA';
      await api(`${endpoint}/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status })
      });
      showMessage('Situação atualizada.');
      await loadConditions();
    } catch (error) {
      showMessage(error.message, true);
    }
  }

  function showDetails(id) {
    const condition = conditions.find((item) => item.id === id);
    const details = cloneTemplate('templateDetalheCondicao');
    setText(details, 'titulo', `${condition.codigo} — ${condition.nome}`);
    setText(details, 'descricao', condition.descricao || '');
    setText(details, 'tipo', condition.tipo === 'AVISTA' ? 'À vista' : 'A prazo');
    setText(details, 'parcelas', condition.quantidade_parcelas);
    setText(
      details,
      'vencimentos',
      condition.vencimentosDias.map((days, index) => `Parcela ${index + 1}: ${days} dias`).join('\n')
    );
    setText(details, 'status', condition.status === 'ATIVA' ? 'Ativa' : 'Inativa');
    setText(details, 'observacoes', condition.observacoes || '—');
    $('conteudoDetalheCondicao').replaceChildren(details);
    $('detalheCondicao').showModal();
  }

  $('formCondicao').addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = $('condicaoId').value;
    const body = {
      nome: $('condicaoNome').value,
      descricao: $('condicaoDescricao').value,
      tipo: $('condicaoTipo').value,
      quantidadeParcelas: $('quantidadeParcelas').value,
      intervaloDias: $('intervaloDias').value,
      primeiroVencimentoDias: $('primeiroVencimentoDias').value,
      vencimentosDias: dueDates(),
      observacoes: $('condicaoObservacoes').value
    };

    try {
      await api(id ? `${endpoint}/${encodeURIComponent(id)}` : endpoint, {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(body)
      });
      showMessage('Condição de pagamento salva.');
      clearForm();
      await loadConditions();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  ['quantidadeParcelas', 'intervaloDias', 'primeiroVencimentoDias'].forEach((id) => {
    $(id).addEventListener('input', updateDueDates);
  });
  $('personalizarVencimentos').addEventListener('change', updateDueDates);
  $('condicaoTipo').addEventListener('change', () => {
    if ($('condicaoTipo').value === 'AVISTA') {
      $('quantidadeParcelas').value = '1';
      $('primeiroVencimentoDias').value = '0';
      $('intervaloDias').value = '0';
      $('personalizarVencimentos').checked = false;
    }
    updateDueDates();
  });
  $('btnCancelarCondicao').addEventListener('click', clearForm);
  $('btnBuscarCondicao').addEventListener('click', loadConditions);
  $('buscaCondicao').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      loadConditions();
    }
  });
  $('filtroStatusCondicao').addEventListener('change', loadConditions);
  $('fecharDetalheCondicao').addEventListener('click', () => $('detalheCondicao').close());

  if (!token()) {
    location.replace('/login.html');
    return;
  }
  updateDueDates();
  loadConditions();
})();
