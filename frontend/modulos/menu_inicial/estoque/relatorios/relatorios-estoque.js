(function () {
  const TOKEN_KEY = 'api_banco_sessao_token';
  const $ = (id) => document.getElementById(id);

  function setStatus(msg, erro) {
    const el = $('statusRelatorio');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('erro', Boolean(erro));
  }

  async function api(url) {
    const headers = {};
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    if (token) headers['x-session-token'] = token;
    const resp = await fetch(url, { headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || 'Erro ao gerar relatório.');
    return data;
  }

  function montarParams() {
    return new URLSearchParams({
      tipo: $('relTipo').value,
      dataInicial: $('relDataIni').value,
      dataFinal: $('relDataFim').value,
      depositoId: $('relDeposito').value,
      produtoId: $('relProduto').value,
    });
  }

  async function carregarAuxiliares() {
    const [depResp, prodResp] = await Promise.all([
      api('/api/estoque/depositos?ativos=1'),
      api('/api/cadastros/produtos?status=TODOS&limite=200').catch(() => ({ produtos: [] })),
    ]);
    (depResp.depositos || []).forEach((d) => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = `${d.codigo} — ${d.nome}`;
      $('relDeposito').append(opt);
    });
    (prodResp.produtos || []).forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.codigo} — ${p.nome}`;
      $('relProduto').append(opt);
    });
  }

  async function gerar() {
    setStatus('Gerando relatório...');
    try {
      const data = await api(`/api/estoque/relatorios?${montarParams()}`);
      const rel = data.relatorio || {};
      $('tituloRelatorio').textContent = rel.titulo || 'Relatório de Estoque';
      const thead = $('theadRelatorio');
      const tbody = $('tbodyRelatorio');
      const trHead = document.createElement('tr');
      (rel.colunas || []).forEach((c) => {
        const th = document.createElement('th');
        th.textContent = c;
        trHead.append(th);
      });
      thead.replaceChildren(trHead);
      const linhas = rel.linhas || [];
      if (!linhas.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = Math.max(1, (rel.colunas || []).length);
        td.className = 'muted';
        td.textContent = 'Nenhum registro encontrado para os filtros informados.';
        tr.append(td);
        tbody.replaceChildren(tr);
      } else {
        tbody.replaceChildren(...linhas.map((linha) => {
          const tr = document.createElement('tr');
          Object.values(linha).forEach((val) => {
            const td = document.createElement('td');
            if (typeof val === 'number') td.textContent = val.toLocaleString('pt-BR', { maximumFractionDigits: 6 });
            else td.textContent = val ?? '—';
            tr.append(td);
          });
          return tr;
        }));
      }
      setStatus(`${linhas.length} registro(s) exibido(s).`);
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  async function exportar() {
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    const resp = await fetch(`/api/estoque/relatorios/exportar?${montarParams()}`, {
      headers: token ? { 'x-session-token': token } : {},
    });
    if (!resp.ok) {
      const data = await resp.json().catch(() => ({}));
      return setStatus(data.error || 'Não foi possível exportar.', true);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `relatorio-estoque-${$('relTipo').value.toLowerCase()}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatus('Arquivo exportado com sucesso.');
  }

  document.addEventListener('DOMContentLoaded', async () => {
    try {
      await api('/api/auth/me');
      await carregarAuxiliares();
      await gerar();
    } catch (e) {
      setStatus(e.message, true);
    }
    $('btnGerar').addEventListener('click', gerar);
    $('btnExportar').addEventListener('click', exportar);
    $('relTipo').addEventListener('change', gerar);
  });
})();
