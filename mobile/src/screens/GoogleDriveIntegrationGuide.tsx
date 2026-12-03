import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../ui/text';
import { apiRequest } from '../api/client';
import { AuthContext } from '../context/AuthContext';
import { AppButton, AppDialog, EmptyState, Panel } from '../ui/components';
import { colors } from '../ui/theme';
import { formatBrazilianDate } from '../utils/date';

// "Google Drive do condomínio". Desde 03/12/2026 todo documento do condomínio
// (prestação de contas, extratos, regimento, ocorrências, comprovantes de
// acordo) é criado com a conta Google do PRÓPRIO condomínio, nunca com a conta
// do Lar em Dia. O síndico conecta o do seu condomínio; o admin geral vê e
// conecta o de qualquer um. Subsíndico só acompanha. Ver
// api/src/routes/googleDriveRoutes.ts e api/src/services/googleDriveService.ts.

type DriveStatus = {
  condominiumId: string;
  condominiumName: string;
  connected: boolean;
  accountEmail: string | null;
  connectedAt: string | null;
  connectedBy: string | null;
  folderUrl: string | null;
  pendingFiles: number;
  serverConfigured: boolean;
};

const FOLDERS = ['Prestação de contas (por mês)', 'Ocorrências (por mês)', 'Acordos (por mês)', 'Regimento interno'];

function DriveCard({ status, canManage, onChanged, token }: { status: DriveStatus; canManage: boolean; onChanged: () => Promise<void>; token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (poll.current) clearInterval(poll.current); }, []);
  const body = (extra: Record<string, unknown> = {}) => JSON.stringify({ condominiumId: status.condominiumId, ...extra });

  const connect = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const { url } = await apiRequest<{ url: string }>('/google-drive/connect', token, { method: 'POST', body: body() });
      if (Platform.OS === 'web' && typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
      else await Linking.openURL(url);
      setNotice('Uma janela do Google foi aberta. Entre com a conta Google do CONDOMÍNIO e autorize. Esta tela atualiza sozinha.');
      // A conexão termina na janela do Google: acompanha até aparecer.
      let tries = 0;
      if (poll.current) clearInterval(poll.current);
      poll.current = setInterval(async () => {
        tries += 1;
        try {
          const fresh = await apiRequest<DriveStatus>(`/google-drive/status?condominiumId=${status.condominiumId}`, token);
          if (fresh.connected && fresh.connectedAt !== status.connectedAt) {
            if (poll.current) clearInterval(poll.current);
            setNotice('Google Drive conectado.');
            await onChanged();
          }
        } catch { /* tenta de novo */ }
        if (tries > 60 && poll.current) clearInterval(poll.current);
      }, 3000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível iniciar a conexão.');
    } finally { setBusy(false); }
  };

  const disconnect = async () => {
    setConfirmDisconnect(false); setBusy(true); setError(''); setNotice('');
    try {
      const result = await apiRequest<{ message: string }>('/google-drive/disconnect', token, { method: 'POST', body: body() });
      setNotice(result.message); await onChanged();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível desconectar.'); }
    finally { setBusy(false); }
  };

  const migrate = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await apiRequest<{ moved: number; failed: number; skipped?: string; pendingFiles: number }>('/google-drive/migrate', token, { method: 'POST', body: body() });
      if (result.skipped && !result.moved) setError(result.skipped);
      else if (result.failed) setError(`${result.moved} arquivo(s) movido(s); ${result.failed} falharam e continuam onde estavam (tente de novo).`);
      else setNotice(result.pendingFiles ? `${result.moved} arquivo(s) movido(s); ${result.pendingFiles} ainda pendente(s).` : `${result.moved} arquivo(s) movido(s). Todos os documentos estão no Drive do condomínio.`);
      await onChanged();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Falha ao mover os arquivos.'); }
    finally { setBusy(false); }
  };

  return (
    <View style={[s.card, status.connected ? s.cardOk : s.cardWarn]}>
      <View style={s.cardHeader}>
        <Text style={s.cardTitle}>{status.condominiumName}</Text>
        <Text style={[s.badge, status.connected ? s.badgeOk : s.badgeWarn]}>{status.connected ? 'Conectado' : 'Não conectado'}</Text>
      </View>
      {status.connected ? <>
        <Text style={s.line}>Conta Google: <Text style={s.strong}>{status.accountEmail || '—'}</Text></Text>
        <Text style={s.line}>Conectado em {status.connectedAt ? formatBrazilianDate(status.connectedAt) : '—'}{status.connectedBy ? ` por ${status.connectedBy}` : ''}</Text>
        {status.pendingFiles > 0
          ? <Text style={s.warnText}>{status.pendingFiles} documento(s) antigo(s) ainda fora do Drive do condomínio. Eles são movidos automaticamente; use "Mover agora" para não esperar.</Text>
          : <Text style={s.okText}>Todos os documentos estão no Drive do condomínio.</Text>}
      </> : <Text style={s.warnText}>Enquanto o Drive não for conectado, ninguém consegue anexar documentos neste condomínio{status.pendingFiles > 0 ? `, e ${status.pendingFiles} documento(s) antigo(s) aguardam a conexão para serem movidos` : ''}.</Text>}
      {!status.serverConfigured ? <Text style={s.error}>A integração com o Google ainda não foi configurada no servidor.</Text> : null}
      {error ? <Text style={s.error}>{error}</Text> : null}
      {notice ? <Text style={s.notice}>{notice}</Text> : null}
      <View style={s.actions}>
        {status.folderUrl ? <Pressable onPress={() => Linking.openURL(status.folderUrl!)} style={s.linkButton}><Text style={s.linkButtonText}>Abrir pasta no Drive</Text></Pressable> : null}
        {canManage ? <>
          <View style={s.action}><AppButton title={status.connected ? 'Conectar outra conta' : 'Conectar Google Drive'} onPress={connect} disabled={busy || !status.serverConfigured} variant={status.connected ? 'secondary' : 'primary'} /></View>
          {status.connected && status.pendingFiles > 0 ? <View style={s.action}><AppButton title={busy ? 'Movendo...' : 'Mover agora'} onPress={migrate} disabled={busy} variant="secondary" /></View> : null}
          {status.connected ? <View style={s.action}><AppButton title="Desconectar" onPress={() => setConfirmDisconnect(true)} disabled={busy} variant="danger" /></View> : null}
        </> : null}
      </View>
      <AppDialog
        visible={confirmDisconnect}
        title="Desconectar o Google Drive?"
        message="Os documentos continuam no Drive do condomínio (são dele). Mas, até conectar de novo, ninguém consegue anexar documentos e os anexos não abrem pelo sistema."
        confirmLabel="Desconectar"
        cancelLabel="Voltar"
        onConfirm={() => { void disconnect(); }}
        onClose={() => setConfirmDisconnect(false)}
      />
    </View>
  );
}

export default function GoogleDriveIntegrationGuide() {
  const { user, userToken } = useContext(AuthContext);
  const role = user?.role || '';
  const isAdmin = role === 'admin_geral';
  const canManage = isAdmin || role === 'sindico';
  const [items, setItems] = useState<DriveStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!userToken) return;
    setLoading(true); setError('');
    try {
      if (isAdmin) setItems((await apiRequest<{ condominiums: DriveStatus[] }>('/google-drive/condominiums', userToken)).condominiums);
      else setItems([await apiRequest<DriveStatus>('/google-drive/status', userToken)]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Falha ao carregar a situação do Google Drive.'); }
    finally { setLoading(false); }
  }, [userToken, isAdmin]);
  useEffect(() => { void load(); }, [load]);

  if (!['admin_geral', 'sindico', 'subsindico'].includes(role)) {
    return <ScrollView contentContainerStyle={s.container}><EmptyState title="Área restrita" description="Esta tela é da gestão do condomínio." /></ScrollView>;
  }

  return (
    <ScrollView contentContainerStyle={s.container}>
      <Panel>
        <Text style={s.eyebrow}>DOCUMENTOS</Text>
        <Text style={s.title}>Google Drive do condomínio</Text>
        <Text style={s.description}>
          Todos os documentos do condomínio — notas e comprovantes da prestação de contas, extratos, regimento interno, anexos de ocorrência e comprovantes de acordo — ficam no Google Drive da conta do próprio condomínio. O condomínio é o dono dos arquivos e o espaço usado é o da conta dele. O Lar em Dia não guarda documentos.
        </Text>
        <View style={s.callout}>
          <Text style={s.calloutTitle}>Como conectar</Text>
          <Text style={s.calloutText}>1. Clique em "Conectar Google Drive" e entre com a conta Google do CONDOMÍNIO (não a pessoal).</Text>
          <Text style={s.calloutText}>2. Autorize o Lar em Dia. Ele só consegue ver e mexer nos arquivos que ele mesmo criar — nada mais do seu Drive.</Text>
          <Text style={s.calloutText}>3. O sistema cria a pasta "Lar em Dia - {isAdmin ? 'nome do condomínio' : (items[0]?.condominiumName || 'nome do condomínio')}" com uma pasta para cada área:</Text>
          {FOLDERS.map(folder => <Text key={folder} style={s.folderLine}>📁 {folder}</Text>)}
          <Text style={s.calloutText}>Os documentos antigos são movidos para lá automaticamente.</Text>
          {!canManage ? <Text style={s.calloutText}>Só o síndico pode conectar ou desconectar.</Text> : null}
        </View>
      </Panel>
      {error ? <Text style={s.error}>{error}</Text> : null}
      {loading && !items.length ? <Text style={s.line}>Carregando...</Text> : null}
      {items.map(item => <DriveCard key={item.condominiumId} status={item} canManage={canManage} onChanged={load} token={userToken!} />)}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  container: { padding: 16, gap: 16, paddingBottom: 40 },
  eyebrow: { fontSize: 12, fontWeight: '900', color: colors.primary, letterSpacing: 1 },
  title: { fontSize: 22, fontWeight: '900', color: colors.ink, marginTop: 4 },
  description: { fontSize: 14, color: colors.muted, marginTop: 8, lineHeight: 21 },
  callout: { backgroundColor: colors.softBlue, borderRadius: 12, padding: 14, borderLeftWidth: 4, borderLeftColor: colors.primary, marginTop: 14, gap: 4 },
  calloutTitle: { fontSize: 14, fontWeight: '900', color: colors.primaryDark, marginBottom: 4 },
  calloutText: { fontSize: 13, color: colors.ink, lineHeight: 20 },
  folderLine: { fontSize: 13, color: colors.ink, lineHeight: 20, marginLeft: 14 },
  card: { backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: colors.border, borderLeftWidth: 5, padding: 16, gap: 6 },
  cardOk: { borderLeftColor: '#16a34a' },
  cardWarn: { borderLeftColor: colors.amber },
  cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
  cardTitle: { fontSize: 17, fontWeight: '900', color: colors.ink, flexShrink: 1 },
  badge: { fontSize: 12, fontWeight: '900', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, overflow: 'hidden' },
  badgeOk: { backgroundColor: '#dcfce7', color: '#166534' },
  badgeWarn: { backgroundColor: '#fef3c7', color: '#92400e' },
  line: { fontSize: 14, color: colors.ink },
  strong: { fontWeight: '900' },
  okText: { fontSize: 13, color: '#166534', fontWeight: '700' },
  warnText: { fontSize: 13, color: '#92400e', fontWeight: '700', lineHeight: 19 },
  error: { color: colors.red, fontWeight: '700' },
  notice: { color: '#166534', fontWeight: '700' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 8, alignItems: 'center' },
  action: { minWidth: 180 },
  linkButton: { paddingHorizontal: 12, paddingVertical: 10 },
  linkButtonText: { color: colors.primary, fontWeight: '900' },
});
