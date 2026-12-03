import { Router, type Request } from 'express';
import jwt from 'jsonwebtoken';
import { authenticate, authorize } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { query } from '../db';
import { config } from '../config';
import {
  buildDriveAuthUrl, createAreaFolders, createCondoRootFolder, exchangeDriveCode, isDriveOAuthConfigured, isFolderUsable, revokeDriveToken,
} from '../services/googleDriveService';
import { decryptDriveToken, encryptDriveToken } from '../services/driveTokenCrypto';
import { countPendingFiles, migrateCondominiumFilesToDrive } from '../services/driveMigrationService';

// Conexão do Google Drive da conta do PRÓPRIO condomínio (ver
// googleDriveService). Síndico e subsíndico conectam o do seu condomínio;
// admin geral, o de qualquer um (condominiumId no corpo/consulta).
const router = Router();

const STATE_AUDIENCE = 'google-drive-connect';
type DriveState = { condominiumId: string; userId: string };

// Conexão/desconexão vão para a Auditoria (também quando quem fez foi o admin
// geral, que logAudit não registra — e o retorno do Google nem tem sessão).
const auditDrive = async (condominiumId: string, userId: string, action: string, description: string) => {
  try {
    await query(
      `insert into audit_log(condominium_id,actor_id,actor_role,actor_name,feature,action,description)
       select $1, u.id, u.role, coalesce(u.full_name, u.username), 'suporte_admin', $3, $4 from users u where u.id=$2`,
      [condominiumId, userId, action, description],
    );
  } catch (error) { console.error('Falha ao gravar audit_log do Google Drive', error); }
};

const condominiumIdFor = (req: Request): string | null => {
  if (req.user?.role === 'admin_geral') return String(req.body?.condominiumId || req.query?.condominiumId || '') || null;
  return req.user?.condominiumId || null;
};

const statusOf = async (condominiumId: string) => {
  const result = await query<any>(
    `select c.id, c.name, c.drive_account_email, c.drive_folder_id, c.drive_connected_at, (c.drive_refresh_token_enc is not null) connected,
            coalesce(u.full_name, u.username) connected_by_name
     from condominiums c left join users u on u.id=c.drive_connected_by where c.id=$1`, [condominiumId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    condominiumId: row.id,
    condominiumName: row.name,
    connected: Boolean(row.connected),
    accountEmail: row.drive_account_email,
    connectedAt: row.drive_connected_at,
    connectedBy: row.connected_by_name,
    folderUrl: row.connected && row.drive_folder_id ? `https://drive.google.com/drive/folders/${row.drive_folder_id}` : null,
    pendingFiles: await countPendingFiles(condominiumId),
    serverConfigured: isDriveOAuthConfigured(),
  };
};

router.get('/status', authenticate, authorize('admin_geral', 'sindico', 'subsindico'), asyncHandler(async (req, res) => {
  const condominiumId = condominiumIdFor(req);
  if (!condominiumId) return res.status(400).json({ message: 'Condomínio obrigatório.' });
  const status = await statusOf(condominiumId);
  if (!status) return res.status(404).json({ message: 'Condomínio não encontrado.' });
  return res.json(status);
}));

// Admin geral: situação de todos os condomínios.
router.get('/condominiums', authenticate, authorize('admin_geral'), asyncHandler(async (_req, res) => {
  const result = await query<any>(`select id from condominiums order by name`);
  const items = [];
  for (const row of result.rows) items.push(await statusOf(row.id));
  return res.json({ condominiums: items });
}));

router.post('/connect', authenticate, authorize('admin_geral', 'sindico', 'subsindico'), asyncHandler(async (req, res) => {
  if (!isDriveOAuthConfigured()) return res.status(503).json({ message: 'Integração com o Google Drive não configurada no servidor.' });
  const condominiumId = condominiumIdFor(req);
  if (!condominiumId) return res.status(400).json({ message: 'Condomínio obrigatório.' });
  const exists = await query(`select 1 from condominiums where id=$1`, [condominiumId]);
  if (!exists.rowCount) return res.status(404).json({ message: 'Condomínio não encontrado.' });
  const state = jwt.sign({ condominiumId, userId: req.user!.id } satisfies DriveState, config.accessTokenSecret, { audience: STATE_AUDIENCE, expiresIn: '15m' });
  return res.json({ url: buildDriveAuthUrl(state) });
}));

const page = (title: string, message: string, ok: boolean) => `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f4f6fb;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;max-width:460px;margin:16px;padding:28px;border-radius:16px;box-shadow:0 8px 30px rgba(15,23,42,.08)}h1{font-size:20px;margin:0 0 10px;color:${ok ? '#166534' : '#991b1b'}}p{color:#334155;line-height:1.5}a{color:#1d4ed8;font-weight:700}</style></head>
<body><main><h1>${title}</h1><p>${message}</p><p><a href="${config.webUrl}">Voltar ao Lar em Dia</a></p></main>${ok ? '<script>setTimeout(function(){window.close()},4000)</script>' : ''}</body></html>`;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));

// Retorno do Google (sem sessão: quem autoriza é o state assinado).
router.get('/oauth/callback', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.query.error) return res.status(400).send(page('Conexão cancelada', 'A conta Google não foi conectada. Volte ao Lar em Dia e tente de novo quando quiser.', false));
  let state: DriveState;
  try { state = jwt.verify(String(req.query.state || ''), config.accessTokenSecret, { audience: STATE_AUDIENCE }) as DriveState; }
  catch { return res.status(400).send(page('Link expirado', 'Este pedido de conexão expirou. Volte ao Lar em Dia e clique em "Conectar" de novo.', false)); }

  const condo = await query<{ name: string; drive_folder_id: string | null; drive_account_email: string | null; drive_refresh_token_enc: string | null }>(
    `select name, drive_folder_id, drive_account_email, drive_refresh_token_enc from condominiums where id=$1`, [state.condominiumId],
  );
  if (!condo.rows[0]) return res.status(404).send(page('Condomínio não encontrado', 'O condomínio deste pedido não existe mais.', false));

  try {
    const { refreshToken, email } = await exchangeDriveCode(String(req.query.code || ''));
    if (email && /^laremdia\.condominio@gmail\.com$/i.test(email)) {
      await revokeDriveToken(refreshToken);
      return res.status(400).send(page('Conta errada', 'Esta é a conta do Lar em Dia. Conecte a conta Google do próprio condomínio — os documentos precisam ficar no Drive dele.', false));
    }
    // Mesma conta de antes: reaproveita a pasta (o escopo drive.file continua
    // enxergando o que o sistema criou). Conta diferente: pasta nova.
    let folderId = condo.rows[0].drive_folder_id;
    const sameAccount = Boolean(folderId && email && condo.rows[0].drive_account_email && condo.rows[0].drive_account_email.toLowerCase() === email.toLowerCase());
    if (!sameAccount || !folderId || !(await isFolderUsable(refreshToken, folderId))) folderId = await createCondoRootFolder(refreshToken, condo.rows[0].name);
    const previousToken = condo.rows[0].drive_refresh_token_enc;
    await query(
      `update condominiums set drive_refresh_token_enc=$1, drive_account_email=$2, drive_folder_id=$3, drive_connected_at=now(), drive_connected_by=$4 where id=$5`,
      [encryptDriveToken(refreshToken), email, folderId, state.userId, state.condominiumId],
    );
    if (previousToken) { try { await revokeDriveToken(decryptDriveToken(previousToken)); } catch { /* token antigo já inválido */ } }
    try { await createAreaFolders(state.condominiumId); } catch (error) { console.warn('Drive do condomínio: falha ao criar as pastas das áreas', error); }
    await auditDrive(state.condominiumId, state.userId, 'drive_connected', `Conectou o Google Drive do condomínio (${email || 'conta sem e-mail'})`);
    void migrateCondominiumFilesToDrive(state.condominiumId).catch(error => console.warn('Migração para o Drive do condomínio falhou', error));
    return res.send(page('Google Drive conectado', `Os documentos do condomínio passam a ficar no Google Drive de <b>${escapeHtml(email || 'conta conectada')}</b>, na pasta "Lar em Dia - ${escapeHtml(condo.rows[0].name)}". Os arquivos antigos estão sendo movidos para lá. Esta janela fecha sozinha.`, true));
  } catch (error: any) {
    console.warn('Drive do condomínio: falha na conexão', error?.message || error);
    return res.status(400).send(page('Não foi possível conectar', escapeHtml(error?.message || 'Falha ao conectar a conta Google. Tente de novo.'), false));
  }
}));

router.post('/disconnect', authenticate, authorize('admin_geral', 'sindico', 'subsindico'), asyncHandler(async (req, res) => {
  const condominiumId = condominiumIdFor(req);
  if (!condominiumId) return res.status(400).json({ message: 'Condomínio obrigatório.' });
  const current = await query<{ drive_refresh_token_enc: string | null }>(`select drive_refresh_token_enc from condominiums where id=$1`, [condominiumId]);
  if (!current.rows[0]) return res.status(404).json({ message: 'Condomínio não encontrado.' });
  if (current.rows[0].drive_refresh_token_enc) { try { await revokeDriveToken(decryptDriveToken(current.rows[0].drive_refresh_token_enc)); } catch { /* já inválido */ } }
  // A pasta e os arquivos continuam no Drive do condomínio (são dele); só o
  // acesso do sistema é encerrado. drive_folder_id fica para reaproveitar a
  // pasta se a mesma conta for conectada de novo.
  await query(`update condominiums set drive_refresh_token_enc=null, drive_connected_at=null, drive_connected_by=null where id=$1`, [condominiumId]);
  await auditDrive(condominiumId, req.user!.id, 'drive_disconnected', 'Desconectou o Google Drive do condomínio');
  return res.json({ message: 'Google Drive desconectado. Os documentos continuam no Drive do condomínio; novos anexos ficam bloqueados até conectar de novo.' });
}));

router.post('/migrate', authenticate, authorize('admin_geral', 'sindico', 'subsindico'), asyncHandler(async (req, res) => {
  const condominiumId = condominiumIdFor(req);
  if (!condominiumId) return res.status(400).json({ message: 'Condomínio obrigatório.' });
  const result = await migrateCondominiumFilesToDrive(condominiumId);
  return res.json({ ...result, pendingFiles: await countPendingFiles(condominiumId) });
}));

export default router;
