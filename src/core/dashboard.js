import { all, get } from './db.js';
import { usuarioTemPermissaoEspecial } from '../auth/auth.js';
import { obterIndicadoresEstoque, listarPosicaoEstoque } from '../estoque/estoque.js';
import { listarContasPagar, listarRecebimentosPendentesNF } from '../financeiro/contasPagar.js';

export async function obterDashboardPorUsuario(usuario) {
  const resultado = {
    permissoes: {
      estoque: usuarioTemPermissaoEspecial(usuario, 'dashboard.estoque.visualizar'),
      compras: usuarioTemPermissaoEspecial(usuario, 'dashboard.compras.visualizar'),
      financeiro: usuarioTemPermissaoEspecial(usuario, 'dashboard.financeiro.visualizar'),
    },
    estoque: null,
    compras: null,
    financeiro: null,
  };

  if (resultado.permissoes.estoque) {
    const [indicadores, posMinimo, posSemSaldo, invRow] = await Promise.all([
      obterIndicadoresEstoque(),
      listarPosicaoEstoque({ situacao: 'ABAIXO_MINIMO', limite: 6 }),
      listarPosicaoEstoque({ situacao: 'SEM_SALDO', limite: 6 }),
      get('SELECT COUNT(*) AS total FROM estoque_inventarios'),
    ]);
    const prodAtivosRow = await get("SELECT COUNT(*) AS total FROM produtos WHERE status = 'ATIVO'");
    resultado.estoque = {
      produtosAtivos: Number(prodAtivosRow?.total || 0),
      semSaldo: Number(indicadores.produtosSemSaldo || 0),
      abaixoMinimo: Number(indicadores.abaixoMinimo || 0),
      semDeposito: Number(indicadores.produtosSemDeposito || 0),
      inventariosRealizados: Number(invRow?.total || 0),
      itensAtencao: [...(posMinimo.produtos || []), ...(posSemSaldo.produtos || [])].slice(0, 6).map((i) => ({
        codigo: i.codigo,
        nome: i.nome,
        deposito: i.deposito || 'Sem depósito',
        saldo: i.estoque ?? i.saldo ?? 0,
        unidade: i.unidadeMedida,
        situacao: i.situacao,
      })),
    };
  }

  if (resultado.permissoes.compras) {
    const [solAbertas, ordConfirmadas, ordParciais, recPendentes, ultimasOrdens] = await Promise.all([
      get("SELECT COUNT(*) AS total FROM solicitacoes_compra WHERE status = 'ABERTA'"),
      get("SELECT COUNT(*) AS total FROM ordens_compra WHERE status = 'CONFIRMADA'"),
      get("SELECT COUNT(*) AS total FROM ordens_compra WHERE status = 'PARCIALMENTE_RECEBIDA'"),
      listarRecebimentosPendentesNF(),
      all(
        `SELECT printf('OC%06d', o.codigo) AS numero, f.nome_sistema AS fornecedor, o.status, o.criado_em
         FROM ordens_compra o
         JOIN fornecedores f ON f.id = o.fornecedor_id
         WHERE o.status IN ('CONFIRMADA', 'PARCIALMENTE_RECEBIDA')
         ORDER BY o.criado_em DESC LIMIT 5`
      ),
    ]);
    resultado.compras = {
      solicitacoesAbertas: Number(solAbertas?.total || 0),
      ordensConfirmadas: Number(ordConfirmadas?.total || 0),
      ordensParciais: Number(ordParciais?.total || 0),
      recebimentosSemNF: recPendentes.length,
      ordensPendentes: ultimasOrdens,
    };
  }

  if (resultado.permissoes.financeiro) {
    const [cp, pendentesConfRow] = await Promise.all([
      listarContasPagar({}),
      get("SELECT COUNT(*) AS total FROM contas_pagar WHERE status <> 'CANCELADO' AND situacao_conferencia = 'PENDENTE_CONFERENCIA'"),
    ]);
    const hoje = new Date().toISOString().slice(0, 10);
    const proximos = (cp.parcelas || [])
      .filter((p) => p.saldoAberto > 0 && p.status !== 'CANCELADO')
      .sort((a, b) => a.vencimento.localeCompare(b.vencimento))
      .slice(0, 6)
      .map((p) => ({
        codigo: `CP${String(p.conta_codigo).padStart(6, '0')}`,
        fornecedor: p.fornecedor || p.favorecido || '—',
        parcela: `${p.numero}/${p.total_parcelas}`,
        vencimento: p.vencimento,
        vencida: p.vencimento < hoje,
        saldo: p.saldoAberto,
        conferencia: p.situacao_conferencia,
      }));
    resultado.financeiro = {
      totalEmAberto: cp.resumo?.totalEmAberto || 0,
      totalVencido: cp.resumo?.totalVencido || 0,
      totalAVencer7d: cp.resumo?.totalAVencer7d || 0,
      totalPagoMes: cp.resumo?.totalPagoMes || 0,
      pendentesConferencia: Number(pendentesConfRow?.total || 0),
      proximosVencimentos: proximos,
    };
  }

  return resultado;
}
