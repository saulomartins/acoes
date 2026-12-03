import { Readable } from 'stream';
import { google, drive_v3 } from 'googleapis';
import { config } from '../config';
import { query } from '../db';
import { decryptDriveToken } from './driveTokenCrypto';

// Desde 03/12/2026 todo documento é criado com a conta Google do PRÓPRIO
// condomínio — nunca com a conta da plataforma. No Drive comum, quem envia é o
// dono do arquivo e paga o espaço dele; enviar com laremdia.condominio@gmail.com
// para uma pasta compartilhada deixava a plataforma como dona de tudo.
//
// O condomínio conecta a conta dele (síndico ou admin geral, em "Google Drive
// do condomínio") pelo OAuth do Google com o escopo drive.file: o sistema só
// enxerga os arquivos que ele mesmo criou, nada mais do Drive do condomínio.
// Na conexão o sistema cria a pasta "Lar em Dia - <condomínio>" e, dentro
// dela, uma subpasta por mês (AAAA-MM).
//
// A conta da plataforma (GOOGLE_DRIVE_REFRESH_TOKEN) só é usada para LER e
// APAGAR arquivos antigos que ela criou antes dessa mudança, enquanto a
// migração (driveMigrationService) os copia para o condomínio. Nunca para
// criar arquivo novo.

const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/userinfo.email'];

export const DRIVE_NOT_CONNECTED_MESSAGE = 'O Google Drive do condomínio ainda não foi conectado. O síndico ou o subsíndico conecta em "Google Drive do condomínio" (menu Cadastros), com a conta Google do condomínio.';
export const DRIVE_CONNECTION_LOST_MESSAGE = 'A conexão com o Google Drive do condomínio foi encerrada (a senha da conta mudou ou o acesso foi removido). Conecte de novo em "Google Drive do condomínio".';

export class DriveNotConnectedError extends Error {
  constructor(message = DRIVE_NOT_CONNECTED_MESSAGE) { super(message); this.name = 'DriveNotConnectedError'; }
}

// ---------------------------------------------------------------------------
// OAuth do condomínio
// ---------------------------------------------------------------------------

const oauthClientId = () => process.env.GOOGLE_OAUTH_CLIENT_ID || config.googleDrive.clientId;
const oauthClientSecret = () => process.env.GOOGLE_OAUTH_CLIENT_SECRET || config.googleDrive.clientSecret;
export const driveRedirectUri = () => `${config.apiPublicUrl.replace(/\/$/, '')}/google-drive/oauth/callback`;
export const isDriveOAuthConfigured = () => Boolean(oauthClientId() && oauthClientSecret());

const newOAuthClient = () => new google.auth.OAuth2(oauthClientId(), oauthClientSecret(), driveRedirectUri());

export const buildDriveAuthUrl = (state: string) => newOAuthClient().generateAuthUrl({
  access_type: 'offline',
  // consent: o Google só devolve refresh token na primeira autorização; sem
  // isso, reconectar a mesma conta viria sem token.
  prompt: 'consent select_account',
  include_granted_scopes: false,
  scope: DRIVE_SCOPES,
  state,
});

export const exchangeDriveCode = async (code: string) => {
  const client = newOAuthClient();
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) throw new Error('O Google não devolveu a autorização permanente. Tente conectar de novo.');
  const granted = String(tokens.scope || '');
  if (!granted.includes('drive.file')) throw new Error('A permissão de acesso ao Google Drive não foi concedida. Conecte de novo e marque a opção do Google Drive.');
  client.setCredentials(tokens);
  const info = await google.oauth2({ version: 'v2', auth: client }).userinfo.get();
  return { refreshToken: tokens.refresh_token, email: info.data.email || null };
};

const driveForToken = (refreshToken: string) => {
  const client = newOAuthClient();
  client.setCredentials({ refresh_token: refreshToken });
  return google.drive({ version: 'v3', auth: client });
};

export const createCondoRootFolder = async (refreshToken: string, condominiumName: string) => {
  const created = await driveForToken(refreshToken).files.create({
    requestBody: { name: `Lar em Dia - ${condominiumName}`.slice(0, 200), mimeType: FOLDER_MIME_TYPE },
    fields: 'id',
  });
  if (!created.data.id) throw new Error('Não foi possível criar a pasta do Lar em Dia no Google Drive do condomínio.');
  return created.data.id;
};

// A pasta antiga ainda existe e é acessível com este token? (reconexão da
// mesma conta reaproveita a pasta; apagada ou de outra conta, cria outra).
export const isFolderUsable = async (refreshToken: string, folderId: string) => {
  try {
    const response = await driveForToken(refreshToken).files.get({ fileId: folderId, fields: 'id, trashed, mimeType' });
    return response.data.mimeType === FOLDER_MIME_TYPE && !response.data.trashed;
  } catch { return false; }
};

export const revokeDriveToken = async (refreshToken: string) => {
  try { await newOAuthClient().revokeToken(refreshToken); } catch { /* já revogado: tudo bem */ }
};

// ---------------------------------------------------------------------------
// Drive do condomínio
// ---------------------------------------------------------------------------

type CondoDrive = { drive: drive_v3.Drive; folderId: string; condominiumId: string };
const clientCache = new Map<string, { token: string; drive: drive_v3.Drive }>();
const monthFolderCache = new Map<string, string>();

const isInvalidGrant = (error: any) => /invalid_grant|unauthorized_client|Token has been expired or revoked/i.test(String(error?.response?.data?.error || error?.message || ''));
const isNotFound = (error: any) => Number(error?.code || error?.response?.status) === 404;
const isAccessError = (error: any) => [401, 403, 404].includes(Number(error?.code || error?.response?.status));

export const getCondoDrive = async (condominiumId: string): Promise<CondoDrive> => {
  if (!isDriveOAuthConfigured()) throw new DriveNotConnectedError('Integração com o Google Drive não configurada no servidor.');
  const result = await query<{ drive_refresh_token_enc: string | null; drive_folder_id: string | null }>(
    `select drive_refresh_token_enc, drive_folder_id from condominiums where id=$1`, [condominiumId],
  );
  const row = result.rows[0];
  if (!row?.drive_refresh_token_enc || !row.drive_folder_id) throw new DriveNotConnectedError();
  let token: string;
  try { token = decryptDriveToken(row.drive_refresh_token_enc); }
  catch { throw new DriveNotConnectedError(DRIVE_CONNECTION_LOST_MESSAGE); }
  const cached = clientCache.get(condominiumId);
  const drive = cached && cached.token === token ? cached.drive : driveForToken(token);
  clientCache.set(condominiumId, { token, drive });
  return { drive, folderId: row.drive_folder_id, condominiumId };
};

// Pasta raiz apagada no Drive pelo condomínio: recria e grava, para os
// próximos envios não falharem para sempre.
const recreateRootFolder = async (condo: CondoDrive) => {
  const name = (await query<{ name: string }>(`select name from condominiums where id=$1`, [condo.condominiumId])).rows[0]?.name || 'Condomínio';
  const created = await condo.drive.files.create({ requestBody: { name: `Lar em Dia - ${name}`.slice(0, 200), mimeType: FOLDER_MIME_TYPE }, fields: 'id' });
  if (!created.data.id) throw new Error('Não foi possível recriar a pasta do Lar em Dia no Google Drive do condomínio.');
  await query(`update condominiums set drive_folder_id=$1 where id=$2`, [created.data.id, condo.condominiumId]);
  for (const key of [...monthFolderCache.keys()]) if (key.startsWith(`${condo.folderId}:`)) monthFolderCache.delete(key);
  condo.folderId = created.data.id;
};

const monthLabel = (referenceMonth: string) => {
  const match = String(referenceMonth || '').match(/^(\d{4})-(\d{2})/);
  if (!match) throw new Error('Mês de referência inválido para organizar a pasta no Drive.');
  return `${match[1]}-${match[2]}`;
};

// Mês corrente no horário de Brasília (AAAA-MM-01), para documentos sem mês de
// referência próprio (ex.: comprovante de correção de acordo).
export const currentMonthSaoPaulo = () => `${new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).slice(0, 7)}-01`;

// Organização dentro da pasta única "Lar em Dia - <condomínio>": uma pasta por
// área do sistema e, nas áreas com documentos mensais, uma subpasta por mês.
//   Lar em Dia - Residencial X/
//     Prestação de contas/2026-12/...
//     Ocorrências/2026-12/...
//     Acordos/2026-12/...
//     Regimento interno/...
// Área nova do sistema que precise guardar arquivo: acrescentar aqui.
export const DRIVE_AREAS = {
  prestacaoContas: 'Prestação de contas',
  ocorrencias: 'Ocorrências',
  acordos: 'Acordos',
  regimento: 'Regimento interno',
} as const;
export type DriveArea = keyof typeof DRIVE_AREAS;

const findOrCreateChild = async (condo: CondoDrive, parentId: string, name: string): Promise<string> => {
  const cacheKey = `${condo.folderId}:${parentId}:${name}`;
  const cached = monthFolderCache.get(cacheKey);
  if (cached) return cached;
  const escaped = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const existing = await condo.drive.files.list({
    q: `'${parentId}' in parents and name='${escaped}' and mimeType='${FOLDER_MIME_TYPE}' and trashed=false`,
    fields: 'files(id)',
  });
  let id = existing.data.files?.[0]?.id || null;
  if (!id) {
    const created = await condo.drive.files.create({ requestBody: { name, mimeType: FOLDER_MIME_TYPE, parents: [parentId] }, fields: 'id' });
    id = created.data.id || null;
  }
  if (!id) throw new Error(`Falha ao criar a pasta "${name}" no Google Drive do condomínio.`);
  monthFolderCache.set(cacheKey, id);
  return id;
};

const folderFor = async (condo: CondoDrive, area: DriveArea, referenceMonth: string | null) => {
  const areaId = await findOrCreateChild(condo, condo.folderId, DRIVE_AREAS[area]);
  return referenceMonth ? findOrCreateChild(condo, areaId, monthLabel(referenceMonth)) : areaId;
};

// Cria as pastas de todas as áreas logo na conexão, para o condomínio já ver
// a organização completa no Drive dele.
export const createAreaFolders = async (condominiumId: string) => {
  const condo = await getCondoDrive(condominiumId);
  for (const area of Object.keys(DRIVE_AREAS) as DriveArea[]) await findOrCreateChild(condo, condo.folderId, DRIVE_AREAS[area]);
};

const withConnectionCheck = async <T>(work: () => Promise<T>): Promise<T> => {
  try { return await work(); }
  catch (error) {
    if (isInvalidGrant(error)) throw new DriveNotConnectedError(DRIVE_CONNECTION_LOST_MESSAGE);
    throw error;
  }
};

// Envia um arquivo para o Drive do condomínio, na pasta da área
// (e na subpasta do mês, quando referenceMonth vem preenchido). Devolve o id
// do arquivo no Drive.
export const uploadCondoFile = async (
  condominiumId: string,
  file: { area: DriveArea; referenceMonth: string | null; fileName: string; mimeType: string; buffer: Buffer },
): Promise<string> => withConnectionCheck(async () => {
  const condo = await getCondoDrive(condominiumId);
  const send = async () => {
    const parent = await folderFor(condo, file.area, file.referenceMonth);
    const created = await condo.drive.files.create({
      requestBody: { name: file.fileName, parents: [parent] },
      media: { mimeType: file.mimeType, body: Readable.from(file.buffer) },
      fields: 'id',
    });
    if (!created.data.id) throw new Error('Falha ao enviar o arquivo para o Google Drive do condomínio.');
    return created.data.id;
  };
  try { return await send(); }
  catch (error) {
    if (!isNotFound(error)) throw error;
    await recreateRootFolder(condo);
    return send();
  }
});

export const getCondoFileSize = async (condominiumId: string, fileId: string): Promise<number | null> => withConnectionCheck(async () => {
  const condo = await getCondoDrive(condominiumId);
  const response = await condo.drive.files.get({ fileId, fields: 'id, size, trashed' });
  if (response.data.trashed) return null;
  return response.data.size ? Number(response.data.size) : null;
});

// Lê um arquivo do condomínio. Arquivo antigo, ainda da conta da plataforma
// (a conta do condomínio não o enxerga), é lido pela plataforma até a
// migração movê-lo.
export const downloadCondoFile = async (condominiumId: string, fileId: string): Promise<Buffer> => {
  let condoError: unknown = null;
  try {
    const condo = await getCondoDrive(condominiumId);
    const response = await condo.drive.files.get({ fileId, alt: 'media' }, { responseType: 'arraybuffer' });
    return Buffer.from(response.data as ArrayBuffer);
  } catch (error) {
    condoError = error;
    if (!(error instanceof DriveNotConnectedError) && !isAccessError(error) && !isInvalidGrant(error)) throw error;
  }
  if (isPlatformDriveConfigured()) {
    try { return await downloadPlatformFile(fileId); } catch { /* cai no erro do condomínio */ }
  }
  if (isInvalidGrant(condoError)) throw new DriveNotConnectedError(DRIVE_CONNECTION_LOST_MESSAGE);
  throw condoError instanceof Error ? condoError : new Error('Falha ao buscar o arquivo no Google Drive.');
};

// Melhor esforço: apaga da conta do condomínio e, se for arquivo antigo, da
// plataforma. Nunca bloqueia a operação principal.
export const deleteCondoFile = async (condominiumId: string, fileId: string): Promise<void> => {
  try {
    const condo = await getCondoDrive(condominiumId);
    await condo.drive.files.delete({ fileId });
    return;
  } catch { /* segue para a plataforma */ }
  await deletePlatformFile(fileId);
};

// ---------------------------------------------------------------------------
// Conta da plataforma — SOMENTE leitura/exclusão de arquivos antigos
// ---------------------------------------------------------------------------

let platformClient: drive_v3.Drive | null = null;
export const isPlatformDriveConfigured = () =>
  Boolean(config.googleDrive.clientId && config.googleDrive.clientSecret && config.googleDrive.refreshToken);

const getPlatformDrive = (): drive_v3.Drive => {
  if (platformClient) return platformClient;
  if (!isPlatformDriveConfigured()) throw new Error('Conta antiga do Google Drive da plataforma não configurada.');
  const auth = new google.auth.OAuth2(config.googleDrive.clientId, config.googleDrive.clientSecret);
  auth.setCredentials({ refresh_token: config.googleDrive.refreshToken });
  platformClient = google.drive({ version: 'v3', auth });
  return platformClient;
};

export const downloadPlatformFile = async (fileId: string): Promise<Buffer> => {
  const response = await getPlatformDrive().files.get({ fileId, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
  return Buffer.from(response.data as ArrayBuffer);
};

export const deletePlatformFile = async (fileId: string): Promise<void> => {
  if (!isPlatformDriveConfigured()) return;
  try { await getPlatformDrive().files.delete({ fileId, supportsAllDrives: true }); } catch { /* melhor esforço */ }
};
