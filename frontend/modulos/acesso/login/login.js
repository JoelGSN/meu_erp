/*
  Login/cadastro do proprietário (usuário único).
  - Não expõe token de API na UI.
  - Token de sessão salvo em sessionStorage.
*/
const CHAVE_SESSAO = 'api_banco_sessao_token';

function obterDestinoPosLogin() {
  const next = new URLSearchParams(window.location.search).get('next') || '';
  if (/^\/[^/]/.test(next)) return next;
  return '/menu.html';
}

function el(id) { return document.getElementById(id); }
function setStatus(id, msg, erro) {
  const n = el(id);
  if (!n) return;
  n.textContent = msg || '';
  n.classList.toggle('erro', Boolean(erro));
}

function setPainelCadastroVisivel(visivel) {
  const painel = el('painelCadastro');
  if (painel) painel.hidden = !visivel;
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || 'Erro na requisição.');
  return data;
}

async function carregarStatus() {
  try {
    const s = await api('/api/auth/status');
    if (s.sessaoValida) {
      window.location.replace(obterDestinoPosLogin());
      return;
    }
    if (!s.cadastroPermitido) {
      const btnCad = el('btnCadastrar');
      if (btnCad) btnCad.disabled = true;
      setStatus('statusCadastro', 'Cadastro bloqueado: proprietário já cadastrado.');
    } else {
      setStatus('statusCadastro', 'Cadastro disponível para o proprietário.');
    }
  } catch (e) {
    setStatus('statusCadastro', e.message, true);
  }
}

async function cadastrar() {
  const username = (el('cadUsuario').value || '').trim() || 'proprietario';
  const senha = el('cadSenha').value || '';
  const senha2 = el('cadSenha2').value || '';
  if (senha !== senha2) return setStatus('statusCadastro', 'As senhas não conferem.', true);
  setStatus('statusCadastro', 'Cadastrando...');
  try {
    await api('/api/auth/cadastro', { method: 'POST', body: JSON.stringify({ username, senha }) });
    setStatus('statusCadastro', 'Cadastro realizado. Agora faça login.');
    el('cadSenha').value = ''; el('cadSenha2').value = '';
    el('btnCadastrar').disabled = true;
  } catch (e) {
    setStatus('statusCadastro', e.message, true);
  }
}

let loginEmAndamento = false;
async function entrar() {
  if (loginEmAndamento) return;
  const username = (el('loginUsuario').value || '').trim() || 'proprietario';
  const senha = el('loginSenha').value || '';
  loginEmAndamento = true;
  const btnEntrar = el('btnEntrar');
  if (btnEntrar) btnEntrar.disabled = true;
  setStatus('statusLogin', 'Entrando...');
  try {
    const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, senha }) });
    sessionStorage.setItem(CHAVE_SESSAO, r.tokenSessao || '');
    el('loginSenha').value = '';
    window.location.replace(obterDestinoPosLogin());
  } catch (e) {
    setStatus('statusLogin', e.message, true);
  } finally {
    loginEmAndamento = false;
    if (btnEntrar) btnEntrar.disabled = false;
  }
}

const btnMostrarCadastro = el('btnMostrarCadastro');
if (btnMostrarCadastro) {
  btnMostrarCadastro.addEventListener('click', () => setPainelCadastroVisivel(true));
}
const btnCadastrar = el('btnCadastrar');
if (btnCadastrar) btnCadastrar.addEventListener('click', cadastrar);
const btnEntrar = el('btnEntrar');
if (btnEntrar) btnEntrar.addEventListener('click', entrar);

['loginUsuario', 'loginSenha'].forEach((id) => {
  const input = el(id);
  if (!input) return;
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    entrar();
  });
});
carregarStatus();
