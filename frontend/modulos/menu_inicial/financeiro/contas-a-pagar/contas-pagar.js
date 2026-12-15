(function(){
  const KEY='api_banco_sessao_token';const state={usuario:null,referencias:{},ordens:[],conta:null,editando:false,op:crypto.randomUUID()};const $=id=>document.getElementById(id);
  const token=()=>sessionStorage.getItem(KEY)||'';
  const clone=id=>$(id).content.cloneNode(true);
  const text=(root,field,value)=>{root.querySelector(`[data-field="${field}"]`).textContent=value??'';};
  function showEmpty(tbody,columns,message){const row=clone('templateLinhaVaziaFinanceira');const cell=row.querySelector('td');cell.colSpan=columns;cell.textContent=message;tbody.replaceChildren(row);}
  function setOptions(select,firstLabel,items,label){const options=[clone('templateOpcaoFinanceira')];const first=options[0].querySelector('option');first.value='';first.textContent=firstLabel;items.forEach(item=>{const option=clone('templateOpcaoFinanceira').querySelector('option');option.value=item.id;option.textContent=label(item);options.push(option);});select.replaceChildren(...options);}
  const tem=p=>state.usuario?.perfil==='PROPRIETARIO'||state.usuario?.flags?.[p]===true||Number(state.usuario?.flags?.[p])===1;
  async function api(url,opt={}){const r=await fetch(url,{...opt,headers:{'Content-Type':'application/json','x-session-token':token(),...(opt.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'Falha na operação.');return d;}
  const money=v=>Number(v||0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});const val=v=>Number(v||0).toLocaleString('pt-BR',{maximumFractionDigits:2});
  const dataBR=v=>{const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(v||''));return m?`${m[3]}/${m[2]}/${m[1]}`:'—';};
  function setStatus(id,msg,bad=false){const x=$(id);if(x){x.textContent=msg||'';x.classList.toggle('erro',Boolean(bad));}}
  function hoje(){return new Date().toISOString().slice(0,10);}
  async function carregarReferencias(){const r=await api('/api/financeiro/contas-pagar/referencias');state.referencias=r;
    setOptions($('fornecedorConta'),'Sem fornecedor cadastrado',r.fornecedores,f=>f.nome);setOptions($('filtroFornecedor'),'Todos',r.fornecedores,f=>f.nome);
    setOptions($('centroConta'),'Sem centro de custo',r.centros,c=>`${c.codigo} — ${c.nome}`);setOptions($('filtroCentro'),'Todos',r.centros,c=>c.nome);
    setOptions($('categoriaConta'),'Sem categoria',r.categorias,c=>c.nome);setOptions($('filtroCategoria'),'Todas',r.categorias,c=>c.nome);
    if(tem('financeiro.contas_pagar.criar')){const o=await api('/api/financeiro/contas-pagar/ordens-documentadas');state.ordens=o.ordens;setOptions($('ordemConta'),'Selecione a Ordem',state.ordens,x=>`${x.numero} — ${x.fornecedor} — ${money(x.valor_ordem)}`);}
    if(tem('financeiro.contas_pagar.pagar')){try{const b=await api('/api/cadastros/bancos');setOptions($('contaBancariaPagamento'),'Não vinculada',b.bancos||[],x=>`${x.nomeBanco} — ${x.agencia||''} / ${x.conta||''}`);}catch{}}
    $('cadastrosFinanceiros').hidden=!state.usuario?.flags?.flag_opcoes;
  }
  function filtros(){const p=new URLSearchParams();const m=[['q','filtroBusca'],['status','filtroStatus'],['origem','filtroOrigem'],['fornecedorId','filtroFornecedor'],['centroCustoId','filtroCentro'],['categoriaId','filtroCategoria'],['dataInicial','filtroDataInicial'],['dataFinal','filtroDataFinal']];for(const [k,id]of m){const v=$(id).value.trim();if(v)p.set(k,v);}return p;}
  async function carregarContas(){if(!tem('financeiro.contas_pagar.visualizar'))return;try{const r=await api('/api/financeiro/contas-pagar?'+filtros());renderLista(r);}catch(e){showEmpty($('tbodyContasPagar'),12,e.message);}}
  function renderLista(r){const x=r.resumo||{};$('totalEmAberto').textContent=money(x.totalEmAberto);$('totalVencido').textContent=money(x.totalVencido);$('totalAVencer').textContent=money(x.totalAVencer);$('totalPago').textContent=money(x.totalPago);$('qtdEmAberto').textContent=x.quantidadeEmAberto||0;$('qtdVencidos').textContent=x.quantidadeVencida||0;
    const tb=$('tbodyContasPagar');if(!r.parcelas?.length){showEmpty(tb,12,'Nenhum título encontrado.');return;}
    const rows=r.parcelas.map(p=>{const row=clone('templateLinhaContaPagar');const tr=row.querySelector('tr');const detalhe=tr.querySelector('.btn-detalhe-conta');detalhe.textContent=`CP${String(p.codigo).padStart(6,'0')} · ${p.fornecedor||p.favorecido}`;detalhe.dataset.id=p.conta_id;text(row,'descricao',p.descricao);text(row,'documento',p.documento_numero||'—');text(row,'centro',p.centro_custo||'—');text(row,'origem',p.origem);text(row,'emissao',dataBR(p.data_emissao));text(row,'vencimento',dataBR(p.vencimento));text(row,'parcela',`${p.numero}/${p.total_parcelas}`);text(row,'original',money(p.valorOriginal));text(row,'pago',money(p.valorPago));text(row,'saldo',money(p.saldoAberto));const tag=tr.querySelector('[data-field="situacao"]');tag.textContent=p.situacao;tag.classList.toggle('tag-urgente',p.situacao==='VENCIDO');const pagar=tr.querySelector('.btn-pagar-conta');pagar.hidden=!(tem('financeiro.contas_pagar.pagar')&&p.saldo_centavos>0);pagar.dataset.conta=p.conta_id;pagar.dataset.parcela=p.id;pagar.dataset.saldo=p.saldoAberto;return row;});
    tb.replaceChildren(...rows);
    tb.querySelectorAll('.btn-detalhe-conta').forEach(b=>b.addEventListener('click',()=>abrirDetalhe(b.dataset.id)));tb.querySelectorAll('.btn-pagar-conta').forEach(b=>b.addEventListener('click',()=>abrirPagamento(b.dataset.conta,b.dataset.parcela,b.dataset.saldo)));
  }
  function novaLinhaParcela(n=1,venc='',valor=''){const row=clone('templateParcelaForm');const tr=row.querySelector('tr');text(row,'numero',n);tr.querySelector('[data-vencimento]').value=venc;tr.querySelector('[data-valor-parcela]').value=valor;const remover=tr.querySelector('[data-remover-parcela]');remover.disabled=n===1;remover.addEventListener('click',()=>{tr.remove();renumerarParcelas();});tr.querySelectorAll('input').forEach(input=>input.addEventListener('input',somarParcelas));return row;}
  function parcelasForm(lista=[{vencimento:'',valor:''}]){$('tbodyParcelasForm').replaceChildren(...lista.map((p,i)=>novaLinhaParcela(i+1,p.vencimento,p.valor)));somarParcelas();}
  function renumerarParcelas(){[...$('tbodyParcelasForm').rows].forEach((r,i)=>{r.querySelector('[data-field="numero"]').textContent=i+1;r.querySelector('[data-remover-parcela]').disabled=i===0;});somarParcelas();}
  function somarParcelas(){const n=[...$('tbodyParcelasForm').querySelectorAll('[data-valor-parcela]')].reduce((s,i)=>s+Number(i.value||0),0);$('somaParcelas').textContent='Soma das parcelas: '+money(n);}
  function resetForm(){state.conta=null;state.editando=false;state.op=crypto.randomUUID();$('contaIdEdicao').value='';$('tituloFormConta').textContent='Novo lançamento';$('btnSalvarConta').textContent='Salvar obrigação';$('origemConta').disabled=false;$('origemConta').value='MANUAL';$('ordemConta').value='';$('fornecedorConta').value='';$('fornecedorConta').disabled=false;$('favorecidoConta').value='';$('descricaoConta').value='';$('centroConta').value='';$('centroConta').disabled=false;$('categoriaConta').value='';$('dataEmissao').value='';$('dataCompetencia').value='';$('dataLancamento').value=hoje();$('documentoOrigem').value='';$('documentoNumero').value='';$('valorOriginal').value='';$('descontoConta').value='0';$('acrescimosConta').value='0';$('valorReconhecido').value='';$('valorReconhecido').readOnly=false;$('justificativaDivergencia').value='';$('observacoesConta').value='';$('btnCancelarEdicaoConta').hidden=true;parcelasForm();alternarOrigem();}
  function abrirFormulario(){resetForm();$('painelCadastroConta').hidden=false;$('painelCadastroConta').scrollIntoView({behavior:'smooth'});}
  function alternarOrigem(){const order=$('origemConta').value==='ORDEM_DE_COMPRA';$('campoOrdem').hidden=!order;$('campoFavorecido').hidden=order;$('campoFornecedor').hidden=order;}
  function selecionarOrdem(){const o=state.ordens.find(x=>x.id===$('ordemConta').value);if(!o)return;$('fornecedorConta').value=o.fornecedor_id;$('centroConta').value=o.centro_custo_id;$('centroConta').disabled=true;$('fornecedorConta').disabled=true;$('descricaoConta').value=`Documento referente à Ordem ${o.numero}`;$('justificativaDivergencia').placeholder=`Valor previsto da Ordem: ${money(o.valor_ordem)}`;}
  async function salvarConta(){const idConta=$('contaIdEdicao').value;const parcelas=[...$('tbodyParcelasForm').rows].map(r=>({vencimento:r.querySelector('[data-vencimento]').value,valor:r.querySelector('[data-valor-parcela]').value}));const totalParcelas=parcelas.reduce((s,p)=>s+Number(p.valor||0),0);const reconhecido=Number($('valorReconhecido').value||0);if(!parcelas.length||Math.round(totalParcelas*100)!==Math.round(reconhecido*100))return setStatus('statusConta','A soma das parcelas precisa corresponder ao valor reconhecido.',true);
    const body={origem:$('origemConta').value,ordemCompraId:$('ordemConta').value||null,fornecedorId:$('fornecedorConta').value||null,favorecido:$('favorecidoConta').value,descricao:$('descricaoConta').value,categoriaId:$('categoriaConta').value||null,centroCustoId:$('centroConta').value||null,dataEmissao:$('dataEmissao').value||null,dataCompetencia:$('dataCompetencia').value||null,dataLancamento:$('dataLancamento').value||hoje(),documentoOrigem:$('documentoOrigem').value,documentoNumero:$('documentoNumero').value,valorOriginal:$('valorOriginal').value,desconto:$('descontoConta').value||'0',acrescimos:$('acrescimosConta').value||'0',valorReconhecido:$('valorReconhecido').value,justificativaDivergencia:$('justificativaDivergencia').value,observacoes:$('observacoesConta').value,parcelas,vencimento:parcelas[0]?.vencimento};
    if(idConta&&(state.conta?.parcelas?.length!==1||parcelas.length!==1)){delete body.valorOriginal;delete body.desconto;delete body.acrescimos;delete body.valorReconhecido;}
    if(idConta){body.justificativa=window.prompt('Justifique a alteração para o histórico:')||'';}else{body.operacaoId=state.op;}
    const btn=$('btnSalvarConta');btn.disabled=true;try{if(idConta){await api('/api/financeiro/contas-pagar/'+encodeURIComponent(idConta),{method:'PUT',body:JSON.stringify(body)});}else{await api('/api/financeiro/contas-pagar',{method:'POST',body:JSON.stringify(body)});state.op=crypto.randomUUID();}setStatus('statusConta',idConta?'Título atualizado.':'Obrigação cadastrada.');$('painelCadastroConta').hidden=true;await carregarContas();}catch(e){setStatus('statusConta',e.message,true);}finally{btn.disabled=false;}}
  async function abrirDetalhe(id) {
    try {
      const r = await api('/api/financeiro/contas-pagar/' + encodeURIComponent(id));
      const conta = r.conta;
      state.conta = conta;
      $('tituloDetalheConta').textContent = `Conta a Pagar ${conta.numero} — ${conta.fornecedor || conta.favorecido}`;
      $('subDetalheConta').textContent = `${conta.origem} · ${conta.descricao} · Saldo ${money(conta.saldoAberto)}`;
      const detalhe = clone('templateDetalheConta');
      text(detalhe, 'valorOriginal', money(conta.valor_original_centavos / 100));
      text(detalhe, 'valorReconhecido', money(conta.valor_reconhecido_centavos / 100));
      text(detalhe, 'saldo', money(conta.saldoAberto));
      text(detalhe, 'documento', conta.documento_numero || '—');
      text(detalhe, 'centro', conta.centro_custo || '—');
      text(detalhe, 'ordem', conta.ordem_codigo ? `OC${String(conta.ordem_codigo).padStart(6, '0')}` : '—');
      const podePagar = tem('financeiro.contas_pagar.pagar');
      const podeEstornar = tem('financeiro.contas_pagar.estornar');
      const parcelas = conta.parcelas.map(parcela => {
        const linha = clone('templateParcelaDetalhe');
        text(linha, 'parcela', `${parcela.numero}/${parcela.total_parcelas}`);
        text(linha, 'vencimento', dataBR(parcela.vencimento));
        text(linha, 'original', money(parcela.valorOriginal));
        text(linha, 'pago', money(parcela.valorPago));
        text(linha, 'saldo', money(parcela.saldoAberto));
        text(linha, 'situacao', parcela.status === 'PAGO' ? 'PAGO' : parcela.vencida ? 'VENCIDO' : parcela.status);
        const botao = linha.querySelector('.btn-pagar-detalhe');
        botao.hidden = !(podePagar && parcela.saldoAberto > 0);
        botao.dataset.parcela = parcela.id;
        botao.dataset.saldo = parcela.saldoAberto;
        return linha;
      });
      detalhe.querySelector('[data-list="parcelas"]').replaceChildren(...parcelas);
      const pagamentos = conta.pagamentos.map(pagamento => {
        const linha = clone('templatePagamentoDetalhe');
        text(linha, 'data', pagamento.data_pagamento);
        text(linha, 'tipo', pagamento.tipo);
        text(linha, 'valor', `${pagamento.tipo === 'ESTORNO' ? '−' : ''}${money(pagamento.valor_centavos / 100)}`);
        text(linha, 'forma', pagamento.forma_pagamento);
        text(linha, 'documento', pagamento.documento || '—');
        text(linha, 'usuario', pagamento.usuario_nome);
        const botao = linha.querySelector('.btn-estornar-detalhe');
        botao.hidden = !(podeEstornar && pagamento.tipo === 'PAGAMENTO' && !conta.pagamentos.some(item => item.pagamento_original_id === pagamento.id));
        botao.dataset.id = pagamento.id;
        return linha;
      });
      const listaPagamentos = detalhe.querySelector('[data-list="pagamentos"]');
      if (pagamentos.length) listaPagamentos.replaceChildren(...pagamentos);
      else showEmpty(listaPagamentos, 7, 'Ainda não há pagamentos.');
      const historico = conta.historico.map(item => {
        const linha = clone('templateHistoricoDetalhe');
        text(linha, 'data', new Date(item.criado_em).toLocaleString('pt-BR'));
        text(linha, 'evento', item.evento);
        text(linha, 'usuario', item.usuario_nome);
        text(linha, 'justificativa', item.justificativa || '—');
        text(linha, 'dados', item.dados_novos || '');
        return linha;
      });
      detalhe.querySelector('[data-list="historico"]').replaceChildren(...historico);
      $('conteudoDetalheConta').replaceChildren(detalhe);
      $('conteudoDetalheConta').querySelectorAll('.btn-pagar-detalhe').forEach(button => button.addEventListener('click', () => abrirPagamento(conta.id, button.dataset.parcela, button.dataset.saldo)));
      $('conteudoDetalheConta').querySelectorAll('.btn-estornar-detalhe').forEach(button => button.addEventListener('click', () => estornar(conta.id, button.dataset.id)));
      $('btnEditarConta').hidden = !tem('financeiro.contas_pagar.editar') || conta.status === 'CANCELADO';
      $('btnCancelarConta').hidden = !tem('financeiro.contas_pagar.cancelar') || conta.status === 'CANCELADO';
      $('painelDetalheConta').hidden = false;
      $('painelDetalheConta').scrollIntoView({ behavior: 'smooth' });
    } catch (e) { alert(e.message); }
  }
  function abrirPagamento(contaId,parcelaId,saldo){$('pagamentoContaId').value=contaId;$('pagamentoParcelaId').value=parcelaId;$('valorPagamento').value=Number(saldo).toFixed(2);$('valorPagamento').max=Number(saldo).toFixed(2);$('dataPagamento').value=hoje();setStatus('statusPagamento','');$('dialogPagamento').showModal();}
  async function confirmarPagamento(){const body={operacaoId:crypto.randomUUID(),valor:$('valorPagamento').value,dataPagamento:$('dataPagamento').value,formaPagamento:$('formaPagamento').value,contaBancariaId:$('contaBancariaPagamento').value||null,documento:$('documentoPagamento').value,observacoes:$('observacoesPagamento').value};const btn=$('btnConfirmarPagamento');btn.disabled=true;try{await api(`/api/financeiro/contas-pagar/${encodeURIComponent($('pagamentoContaId').value)}/parcelas/${encodeURIComponent($('pagamentoParcelaId').value)}/pagamentos`,{method:'POST',body:JSON.stringify(body)});$('dialogPagamento').close();await Promise.all([carregarContas(),abrirDetalhe(body.contaId||$('pagamentoContaId').value)]);}catch(e){setStatus('statusPagamento',e.message,true);}finally{btn.disabled=false;}}
  async function estornar(idConta,idPagamento){const justificativa=window.prompt('Justificativa obrigatória para estornar este pagamento:');if(!justificativa||justificativa.trim().length<5)return;try{await api(`/api/financeiro/contas-pagar/${encodeURIComponent(idConta)}/pagamentos/${encodeURIComponent(idPagamento)}/estorno`,{method:'POST',body:JSON.stringify({operacaoId:crypto.randomUUID(),justificativa})});await Promise.all([carregarContas(),abrirDetalhe(idConta)]);}catch(e){alert(e.message);}}
  async function cancelar(){if(!state.conta)return;const justificativa=window.prompt('Justificativa obrigatória para cancelar este título:');if(!justificativa||justificativa.trim().length<5)return;try{await api(`/api/financeiro/contas-pagar/${encodeURIComponent(state.conta.id)}/cancelar`,{method:'POST',body:JSON.stringify({justificativa})});await Promise.all([carregarContas(),abrirDetalhe(state.conta.id)]);}catch(e){alert(e.message);}}
  function editar(){const c=state.conta;if(!c)return;resetForm();state.conta=c;state.editando=true;$('contaIdEdicao').value=c.id;$('tituloFormConta').textContent='Editar título '+c.numero;$('btnSalvarConta').textContent='Salvar alterações';$('origemConta').value=c.origem;$('origemConta').disabled=true;$('ordemConta').value='';$('fornecedorConta').value=c.fornecedor_id||'';$('fornecedorConta').disabled=Boolean(c.ordem_compra_id);$('favorecidoConta').value=c.favorecido||'';$('descricaoConta').value=c.descricao;$('centroConta').value=c.centro_custo_id||'';$('centroConta').disabled=Boolean(c.ordem_compra_id);$('categoriaConta').value=c.categoria_id||'';$('dataEmissao').value=c.data_emissao||'';$('dataCompetencia').value=c.data_competencia||'';$('dataLancamento').value=c.data_lancamento||hoje();$('documentoOrigem').value=c.documento_origem||'';$('documentoNumero').value=c.documento_numero||'';$('descontoConta').value=(c.desconto_centavos/100).toFixed(2);$('acrescimosConta').value=(c.acrescimos_centavos/100).toFixed(2);$('observacoesConta').value=c.observacoes||'';$('valorOriginal').value=(c.valor_original_centavos/100).toFixed(2);$('valorReconhecido').value=(c.valor_reconhecido_centavos/100).toFixed(2);if(c.parcelas.length===1){$('valorOriginal').disabled=false;$('valorReconhecido').readOnly=false;}else{$('valorOriginal').disabled=true;$('valorReconhecido').readOnly=true;}$('justificativaDivergencia').value='';parcelasForm(c.parcelas.map(p=>({vencimento:p.vencimento,valor:p.valorOriginal.toFixed(2)})));$('btnCancelarEdicaoConta').hidden=false;alternarOrigem();$('painelCadastroConta').hidden=false;$('painelCadastroConta').scrollIntoView({behavior:'smooth'});}
  async function relatorio(){try{const r=await api('/api/financeiro/contas-pagar/relatorios?'+filtros());const linhas=[['Título','Descrição','Fornecedor/favorecido','Documento','Centro de custo','Categoria','Origem','Vencimento','Parcela','Valor original','Pago','Saldo','Situação'],...r.parcelas.map(p=>[`CP${String(p.codigo).padStart(6,'0')}`,p.descricao,p.fornecedor||p.favorecido||'',p.documento_numero||'',p.centro_custo||'',p.categoria||'',p.origem,dataBR(p.vencimento),`${p.numero}/${p.total_parcelas}`,p.valorOriginal,p.valorPago,p.saldoAberto,p.situacao])];const csv='\ufeff'+linhas.map(l=>l.map(x=>'"'+String(x??'').replace(/"/g,'""')+'"').join(';')).join('\r\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));a.download='relatorio-contas-a-pagar.csv';a.click();URL.revokeObjectURL(a.href);}catch(e){alert(e.message);}}
  async function criarCategoria(){try{await api('/api/financeiro/contas-pagar/categorias',{method:'POST',body:JSON.stringify({nome:$('novaCategoriaDespesa').value})});$('novaCategoriaDespesa').value='';await carregarReferencias();alert('Categoria de despesa criada.');}catch(e){alert(e.message);}}
  $('origemConta').addEventListener('change',()=>{alternarOrigem();if($('origemConta').value==='ORDEM_DE_COMPRA')carregarReferencias().catch(()=>{});});$('ordemConta').addEventListener('change',selecionarOrdem);$('btnNovoTitulo').addEventListener('click',abrirFormulario);$('btnFecharFormConta').addEventListener('click',()=>$('painelCadastroConta').hidden=true);$('btnSalvarConta').addEventListener('click',salvarConta);$('btnCancelarEdicaoConta').addEventListener('click',resetForm);$('btnAdicionarParcela').addEventListener('click',()=>{$('tbodyParcelasForm').append(novaLinhaParcela($('tbodyParcelasForm').rows.length+1));renumerarParcelas();});$('btnFecharDetalheConta').addEventListener('click',()=>$('painelDetalheConta').hidden=true);$('btnEditarConta').addEventListener('click',editar);$('btnCancelarConta').addEventListener('click',cancelar);$('btnConfirmarPagamento').addEventListener('click',confirmarPagamento);$('btnFiltrarContas').addEventListener('click',carregarContas);$('btnLimparContas').addEventListener('click',()=>{['filtroBusca','filtroStatus','filtroOrigem','filtroFornecedor','filtroCentro','filtroCategoria','filtroDataInicial','filtroDataFinal'].forEach(i=>$(i).value='');carregarContas();});$('btnRelatorioContas').addEventListener('click',relatorio);$('btnCriarCategoria').addEventListener('click',criarCategoria);$('valorOriginal').addEventListener('input',()=>{const v=Number($('valorOriginal').value||0)-Number($('descontoConta').value||0)+Number($('acrescimosConta').value||0);if(!$('valorReconhecido').readOnly)$('valorReconhecido').value=Math.max(0,v).toFixed(2);});$('descontoConta').addEventListener('input',()=>$('valorOriginal').dispatchEvent(new Event('input')));$('acrescimosConta').addEventListener('input',()=>$('valorOriginal').dispatchEvent(new Event('input')));
  if(!token()){location.replace('/login.html');return;}api('/api/auth/me').then(x=>{state.usuario=x.usuario;if(!tem('financeiro.contas_pagar.visualizar'))$('painelListaContas').hidden=true;if(!state.usuario?.flags?.flag_opcoes)$('cadastrosFinanceiros').hidden=true;carregarReferencias().then(carregarContas).catch(e=>setStatus('statusConta',e.message,true));}).catch(()=>location.replace('/login.html'));
})();
