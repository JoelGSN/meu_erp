(function () {
  'use strict';

  const TOKEN_KEY = 'api_banco_sessao_token';
  const token = () => sessionStorage.getItem(TOKEN_KEY) || '';

  const campoBusca = document.getElementById('campoBuscaDocumento');
  const btnConsultar = document.getElementById('btnConsultarDocumento');
  const btnLimpar = document.getElementById('btnLimparDocumento');
  const statusEl = document.getElementById('statusConsultaDoc');
  const badgeTotal = document.getElementById('badgeTotalDocs');
  const tbody = document.getElementById('tbodyConsultaDoc');
  const modalDoc = document.getElementById('modalAbrirDocumento');
  const modalTitulo = document.getElementById('modalDocTitulo');
  const modalSubtitulo = document.getElementById('modalDocSubtitulo');
  const iframeDoc = document.getElementById('iframeDocumentoModulo');
  const btnFecharModal = document.getElementById('btnFecharModalDoc');
  const btnAbrirNovaAba = document.getElementById('btnAbrirNovaAba');

  let ultimosResultados = [];

  function resolverRotaModulo(item) {
    const origem = String(item?.origem || '').toLowerCase();
    if (origem.includes('contas a pagar') || origem.includes('pagamento efetuado')) return '/contas-pagar.html';
    if (origem.includes('contas a receber') || origem.includes('recebimento efetuado')) return '/contas-receber.html';
    if (origem.includes('recebimento de compra')) return '/recebimentos-compra.html';
    if (origem.includes('ordem de compra')) return '/ordens-compra.html';
    if (origem.includes('solicitação de compra') || origem.includes('solicitacao de compra')) return '/solicitacao-compra.html';
    if (origem.includes('pedido de venda')) return '/vendas-pedidos.html';
    if (origem.includes('venda (pdv)')) return '/vendas-relatorios.html';
    if (origem.includes('orçamento') || origem.includes('orcamento')) return '/vendas-orcamentos.html';
    if (origem.includes('movimentação de estoque') || origem.includes('movimentacao de estoque')) return '/estoque.html';
    if (origem.includes('inventário') || origem.includes('inventario')) return '/inventario.html';
    if (origem.includes('pix')) return '/validacao-pix.html';
    return '';
  }

  function fecharModalDocumento() {
    if (!modalDoc) return;
    modalDoc.style.display = 'none';
    if (iframeDoc) iframeDoc.src = 'about:blank';
  }

  function abrirModalDocumento(item) {
    const rota = resolverRotaModulo(item);
    if (!rota) {
      setStatus(`Não foi possível identificar a tela de origem para "${item?.origem || ''}".`, true);
      return;
    }
    const termoDoc = item.codigoDocumento && item.codigoDocumento !== '—'
      ? item.codigoDocumento
      : (item.numeroDocumento && item.numeroDocumento !== '—' ? item.numeroDocumento : '');
    const url = `${rota}${termoDoc ? `?doc=${encodeURIComponent(termoDoc)}` : ''}`;
    const iframeUrl = `${rota}?popup=1${termoDoc ? `&doc=${encodeURIComponent(termoDoc)}` : ''}&_t=${Date.now()}`;

    if (modalTitulo) modalTitulo.textContent = `${item.origem} — ${termoDoc || 'Documento'}`;
    if (modalSubtitulo) modalSubtitulo.textContent = `${item.parceiro || '—'} · ${formatarValor(item.valor)} · ${item.status || '—'}`;
    if (btnAbrirNovaAba) btnAbrirNovaAba.href = url;

    if (iframeDoc) {
      iframeDoc.onload = () => {
        try {
          const doc = iframeDoc.contentDocument;
          if (!doc || !termoDoc) return;
          const seletores = [
            '#busca', '#filtroBusca', '#campoBusca', '#pesquisa',
            'input[type="search"]', 'input[placeholder*="Busca" i]', 'input[placeholder*="Filtrar" i]',
          ];
          for (const sel of seletores) {
            const el = doc.querySelector(sel);
            if (el) {
              el.value = termoDoc;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              break;
            }
          }
        } catch {
          // Ignora caso o módulo não exponha campo de filtro compatível
        }
      };
      iframeDoc.src = iframeUrl;
    }
    if (modalDoc) modalDoc.style.display = 'flex';
  }

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatarValor(v) {
    if (v == null || v === '') return '—';
    return Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function formatarData(iso) {
    const s = String(iso || '').trim();
    if (!s || s === '—') return '—';
    const d = new Date(s);
    if (!Number.isNaN(d.getTime()) && s.includes('T')) {
      return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    }
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    return s;
  }

  function setStatus(msg, erro = false) {
    if (!statusEl) return;
    statusEl.textContent = msg || '';
    statusEl.style.color = erro ? '#fca5a5' : '#93c5fd';
  }

  async function consultar() {
    const termo = String(campoBusca?.value || '').trim();
    if (!termo) {
      setStatus('Informe o número ou código do documento para consultar.', true);
      campoBusca?.focus();
      return;
    }

    setStatus('Consultando em todas as tabelas de movimentação...');
    btnConsultar.disabled = true;
    try {
      const resp = await fetch(`/api/fiscal/consulta-documento?termo=${encodeURIComponent(termo)}`, {
        headers: {
          'Content-Type': 'application/json',
          'x-session-token': token(),
        },
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 401) {
        window.location.replace('/login.html');
        return;
      }
      if (!resp.ok || !data.ok) {
        throw new Error(data.erro || data.error || data.message || `Erro HTTP ${resp.status}`);
      }

      const lista = Array.isArray(data.resultados) ? data.resultados : [];
      ultimosResultados = lista;
      badgeTotal.textContent = `${lista.length} registro(s)`;
      setStatus(lista.length ? `Consulta concluída para "${termo}".` : `Nenhum documento encontrado para "${termo}".`);

      if (!lista.length) {
        tbody.innerHTML = '<tr><td colspan="11" class="vazio">Nenhum documento encontrado nas tabelas de movimentação.</td></tr>';
        return;
      }

      tbody.innerHTML = lista.map((item, idx) => {
        const parceiroLabel = item.tipoParceiro && item.parceiro && item.parceiro !== '—'
          ? `${esc(item.parceiro)} <small style="opacity:.7">(${esc(item.tipoParceiro)})</small>`
          : esc(item.parceiro || '—');
        const rota = resolverRotaModulo(item);
        return `
          <tr>
            <td><strong>${esc(item.origem)}</strong></td>
            <td>${esc(item.codigoDocumento)}</td>
            <td>${esc(item.numeroDocumento)}</td>
            <td>${esc(item.tipoDocumento)}</td>
            <td>${esc(item.natureza)}</td>
            <td>${parceiroLabel}</td>
            <td>${esc(formatarData(item.dataInsercao))}</td>
            <td class="num">${esc(formatarValor(item.valor))}</td>
            <td><span class="tag">${esc(item.status)}</span></td>
            <td>${esc(item.detalhe || '—')}</td>
            <td>${rota ? `<button type="button" class="sec btn-abrir-doc" data-idx="${idx}">Abrir Documento</button>` : '—'}</td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      setStatus(err.message || 'Erro ao consultar documento.', true);
    } finally {
      btnConsultar.disabled = false;
    }
  }

  function limpar() {
    if (campoBusca) campoBusca.value = '';
    if (badgeTotal) badgeTotal.textContent = '0 registro(s)';
    setStatus('');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="11" class="vazio">Informe um número ou código de documento acima e clique em Consultar.</td></tr>';
    }
    ultimosResultados = [];
    campoBusca?.focus();
  }

  tbody?.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-abrir-doc');
    if (!btn) return;
    const idx = Number(btn.dataset.idx);
    const item = ultimosResultados[idx];
    if (item) abrirModalDocumento(item);
  });

  btnFecharModal?.addEventListener('click', fecharModalDocumento);
  modalDoc?.addEventListener('click', (e) => {
    if (e.target === modalDoc) fecharModalDocumento();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalDoc && modalDoc.style.display !== 'none') {
      fecharModalDocumento();
    }
  });

  document.getElementById('btnExportarConsultaDocCsv')?.addEventListener('click', () => {
    if (!ultimosResultados.length) {
      setStatus('Consulte um documento antes de exportar CSV.', true);
      return;
    }
    const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const linhas = [
      ['Origem', 'Doc_Cod', 'Doc_Num', 'Tipo_Doc', 'Natureza', 'Parceiro', 'Tipo_Parceiro', 'Data_Insercao', 'Valor_BRL', 'Status', 'Detalhes'],
      ...ultimosResultados.map((it) => [
        it.origem || '',
        it.codigoDocumento || '',
        it.numeroDocumento || '',
        it.tipoDocumento || '',
        it.natureza || '',
        it.parceiro || '',
        it.tipoParceiro || '',
        formatarData(it.dataInsercao),
        it.valor == null ? '' : Number(it.valor).toFixed(2).replace('.', ','),
        it.status || '',
        it.detalhe || '',
      ]),
    ];
    const csv = '\uFEFF' + linhas.map((l) => l.map(escCsv).join(';')).join('\r\n') + '\r\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `consulta-documento-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  btnConsultar?.addEventListener('click', consultar);
  btnLimpar?.addEventListener('click', limpar);
  campoBusca?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      consultar();
    }
  });
})();
