import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAIZ_PROJETO = path.resolve(__dirname, '..', '..');
const PREFIXO_VERSAO = 'v1';

let chaveCache = null;

function caminhoArquivoChave() {
  const sqlitePath = String(process.env.API_BANCO_SQLITE_PATH || '').trim();
  const baseDir = sqlitePath ? path.dirname(path.resolve(sqlitePath)) : path.join(RAIZ_PROJETO, 'data');
  return path.join(baseDir, '.credenciais.key');
}

function obterChaveMestra() {
  if (chaveCache) return chaveCache;

  const envKey = String(process.env.APP_ENCRYPTION_KEY || '').trim();
  if (envKey) {
    chaveCache = crypto.createHash('sha256').update(envKey, 'utf8').digest();
    return chaveCache;
  }

  const arquivoChave = caminhoArquivoChave();
  try {
    if (fs.existsSync(arquivoChave)) {
      const hex = fs.readFileSync(arquivoChave, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        chaveCache = Buffer.from(hex, 'hex');
        return chaveCache;
      }
    }
  } catch {}

  const novaChave = crypto.randomBytes(32);
  try {
    fs.mkdirSync(path.dirname(arquivoChave), { recursive: true });
    fs.writeFileSync(arquivoChave, novaChave.toString('hex'), { mode: 0o600 });
  } catch {}
  chaveCache = novaChave;
  return chaveCache;
}

export function criptografarSegredo(valorPlano) {
  const texto = String(valorPlano ?? '').trim();
  if (!texto) return null;
  const chave = obterChaveMestra();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', chave, iv);
  const cifrado = Buffer.concat([cipher.update(texto, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIXO_VERSAO}:${iv.toString('base64')}:${tag.toString('base64')}:${cifrado.toString('base64')}`;
}

export function descriptografarSegredo(valorCifrado) {
  const raw = String(valorCifrado ?? '').trim();
  if (!raw) return null;
  const partes = raw.split(':');
  if (partes.length !== 4 || partes[0] !== PREFIXO_VERSAO) {
    throw new Error('Formato de credencial criptografada inválido.');
  }
  const [, ivB64, tagB64, dataB64] = partes;
  const chave = obterChaveMestra();
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', chave, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
