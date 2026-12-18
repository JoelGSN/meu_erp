/**
 * Prepara apenas massa fictícia mínima no banco temporário para comprovar
 * persistência isolada na Etapa 5.1 (sem operações financeiras reais).
 */
export async function prepararMassaMinimaE2E(baseUrl) {
  const usuarioFicticio = {
    username: 'e2e_infra_user',
    nomeExibicao: 'Usuário Infra E2E',
    senha: 'InfraE2ePassword2026!',
  };

  const resp = await fetch(`${baseUrl}/api/auth/cadastro`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(usuarioFicticio),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(`Falha ao preparar massa mínima E2E: HTTP ${resp.status} - ${data.error || 'erro desconhecido'}`);
  }

  return {
    username: usuarioFicticio.username,
    cadastrado: data.ok === true,
  };
}
