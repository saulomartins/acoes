import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { config } from '../config';

// Cifra o refresh token do Google Drive de cada condomínio antes de gravar no
// banco (AES-256-GCM). A chave vem de DRIVE_TOKEN_KEY; sem ela, é derivada do
// JWT_SECRET — que já é obrigatório e secreto em produção — para não exigir
// mais uma variável. Trocar a chave invalida as conexões gravadas (o
// condomínio só precisa conectar de novo).
const key = () => createHash('sha256').update(process.env.DRIVE_TOKEN_KEY || `drive-token:${config.accessTokenSecret}`).digest();

export const encryptDriveToken = (plain: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join(':');
};

export const decryptDriveToken = (stored: string): string => {
  const [version, iv, tag, data] = stored.split(':');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Token do Google Drive em formato inválido.');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
};
