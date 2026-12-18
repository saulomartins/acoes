// Portaria (só na web). Porteiro: reservas do dia/semana (somente leitura) e
// encomendas. Síndico/subsíndico: o mesmo, mais o cadastro dos porteiros.
import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../ui/text';
import { apiRequest } from '../api/client';
import { AuthContext } from '../context/AuthContext';
import { AppButton, AppDialog, EmptyState, Panel } from '../ui/components';
import { colors, layout } from '../ui/theme';
import { useBreakpoint } from '../ui/responsive';

type Guest = { name: string; document: string | null };
type Reservation = { id: string; space_name: string; starts_at: string; ends_at: string; purpose: string | null; requester_name: string; unit_label: string | null; access_status: 'liberada' | 'aguardando_pagamento'; guests: Guest[] };
type Unit = { id: string; label: string; residents: string[] };
type PackageStatus = 'aguardando_retirada' | 'retirada' | 'cancelada';
type Package = { id: string; unit_label: string; description: string; carrier: string | null; recipient_name: string | null; status: PackageStatus; received_at: string; received_by_name: string | null; notified_count: number; picked_up_at: string | null; picked_up_by_name: string | null; delivered_by_name: string | null; cancel_reason: string | null };
type Staff = { id: string; username: string; full_name: string | null; email: string | null; login_enabled: boolean; active: boolean; last_login_at: string | null };
type Tab = 'reservas' | 'encomendas' | 'porteiros';
type Credential = { initialPassword: string | null; emailSent: boolean; credentialExpiresAt: string };

const dateTime = (value: string) => new Date(value).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const time = (value: string) => new Date(value).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const normalize = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const rangeLabels = { today: 'Hoje', week: 'Próximos 7 dias', two_weeks: 'Próximos 14 dias' } as const;
const packageLabels: Record<PackageStatus, string> = { aguardando_retirada: 'Aguardando retirada', retirada: 'Retirada', cancelada: 'Cancelada' };

export default function Portaria() {
  const { isDesktop } = useBreakpoint();
  const { user, userToken } = useContext(AuthContext);
  const manager = user?.role === 'sindico' || user?.role === 'subsindico';
  const [tab, setTab] = useState<Tab>('reservas');
  const [refreshing, setRefreshing] = useState(false);
  const [dialog, setDialog] = useState({ visible: false, title: '', message: '', tone: 'info' as 'info' | 'success' | 'error' });
  const show = (title: string, message: string, tone: 'info' | 'success' | 'error' = 'info') => setDialog({ visible: true, title, message, tone });
  const [busy, setBusy] = useState<string | null>(null);

  // Reservas
  const [range, setRange] = useState<'today' | 'week' | 'two_weeks'>('today');
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [reservationsEnabled, setReservationsEnabled] = useState(true);
  const [loadingReservations, setLoadingReservations] = useState(true);
  const [openGuests, setOpenGuests] = useState<Record<string, boolean>>({});

  // Encomendas
  const [units, setUnits] = useState<Unit[]>([]);
  const [packages, setPackages] = useState<Package[]>([]);
  const [packageFilter, setPackageFilter] = useState<PackageStatus | 'todas'>('aguardando_retirada');
  const [unitSearch, setUnitSearch] = useState('');
  const [unitId, setUnitId] = useState('');
  const [unitPickerOpen, setUnitPickerOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [carrier, setCarrier] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [pickupNames, setPickupNames] = useState<Record<string, string>>({});
  const [cancelReasons, setCancelReasons] = useState<Record<string, string>>({});
  const [cancelOpen, setCancelOpen] = useState<Record<string, boolean>>({});

  // Porteiros
  const [staff, setStaff] = useState<Staff[]>([]);
  const [staffName, setStaffName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffUsername, setStaffUsername] = useState('');

  const loadReservations = useCallback(async () => {
    if (!userToken) return;
    setLoadingReservations(true);
    try {
      const data = await apiRequest<{ reservationsEnabled: boolean; reservations: Reservation[] }>(`/portaria/reservations?range=${range}`, userToken);
      setReservations(data.reservations); setReservationsEnabled(data.reservationsEnabled);
    } catch (e) { show('Não foi possível carregar as reservas', e instanceof Error ? e.message : 'Tente novamente.', 'error'); }
    finally { setLoadingReservations(false); }
  }, [userToken, range]);

  const loadPackages = useCallback(async () => {
    if (!userToken) return;
    try {
      const query = packageFilter === 'todas' ? '' : `?status=${packageFilter}`;
      const [unitData, packageData] = await Promise.all([
        apiRequest<{ units: Unit[] }>('/portaria/units', userToken),
        apiRequest<{ packages: Package[] }>(`/portaria/packages${query}`, userToken),
      ]);
      setUnits(unitData.units); setPackages(packageData.packages);
    } catch (e) { show('Não foi possível carregar as encomendas', e instanceof Error ? e.message : 'Tente novamente.', 'error'); }
  }, [userToken, packageFilter]);

  const loadStaff = useCallback(async () => {
    if (!userToken || !manager) return;
    try { setStaff((await apiRequest<{ staff: Staff[] }>('/portaria/staff', userToken)).staff); }
    catch (e) { show('Não foi possível carregar os porteiros', e instanceof Error ? e.message : 'Tente novamente.', 'error'); }
  }, [userToken, manager]);

  useEffect(() => { void loadReservations(); }, [loadReservations]);
  useEffect(() => { void loadPackages(); }, [loadPackages]);
  useEffect(() => { void loadStaff(); }, [loadStaff]);
  const refresh = async () => { setRefreshing(true); await Promise.all([loadReservations(), loadPackages(), loadStaff()]); setRefreshing(false); };

  const matchingUnits = useMemo(() => {
    // Sem busca: todas as unidades, para escolher direto na lista.
    const term = normalize(unitSearch.trim());
    if (!term) return units;
    return units.filter(unit => normalize(unit.label).includes(term) || unit.residents.some(name => normalize(name).includes(term)));
  }, [unitSearch, units]);
  const selectedUnit = units.find(unit => unit.id === unitId);

  const registerPackage = async () => {
    if (!userToken) return;
    if (!unitId) { show('Unidade', 'Busque e escolha a unidade da encomenda.', 'error'); return; }
    setBusy('package');
    try {
      const result = await apiRequest<{ message: string }>('/portaria/packages', userToken, { method: 'POST', body: JSON.stringify({ unitId, description, carrier, recipientName }) });
      setUnitId(''); setUnitSearch(''); setUnitPickerOpen(false); setDescription(''); setCarrier(''); setRecipientName('');
      await loadPackages();
      show('Encomenda registrada', result.message, 'success');
    } catch (e) { show('Encomenda não registrada', e instanceof Error ? e.message : 'Tente novamente.', 'error'); }
    finally { setBusy(null); }
  };

  const pickup = async (item: Package) => {
    if (!userToken) return;
    setBusy(item.id);
    try {
      await apiRequest(`/portaria/packages/${item.id}/pickup`, userToken, { method: 'PATCH', body: JSON.stringify({ pickedUpByName: pickupNames[item.id] || '' }) });
      await loadPackages();
      show('Retirada registrada', 'Os moradores da unidade foram avisados.', 'success');
    } catch (e) { show('Retirada não registrada', e instanceof Error ? e.message : 'Tente novamente.', 'error'); }
    finally { setBusy(null); }
  };

  const cancelPackage = async (item: Package) => {
    if (!userToken) return;
    setBusy(item.id);
    try {
      await apiRequest(`/portaria/packages/${item.id}/cancel`, userToken, { method: 'PATCH', body: JSON.stringify({ reason: cancelReasons[item.id] || '' }) });
      await loadPackages();
      show('Registro cancelado', 'A encomenda saiu da lista de pendentes.', 'success');
    } catch (e) { show('Não foi possível cancelar', e instanceof Error ? e.message : 'Tente novamente.', 'error'); }
    finally { setBusy(null); }
  };

  const credentialMessage = (who: string, data: Credential) => data.emailSent
    ? `${who} recebeu por e-mail um link para criar a senha. O link vale por 72 horas.`
    : `Senha temporária de ${who}: ${data.initialPassword}\n\nAnote e entregue pessoalmente: ela aparece só agora e vale por 72 horas. No primeiro acesso, o sistema pede uma senha nova.`;

  const createStaff = async () => {
    if (!userToken) return;
    setBusy('staff');
    try {
      const data = await apiRequest<Credential & { staff: { username: string } }>('/portaria/staff', userToken, { method: 'POST', body: JSON.stringify({ fullName: staffName, email: staffEmail, username: staffUsername }) });
      setStaffName(''); setStaffEmail(''); setStaffUsername('');
      await loadStaff();
      show('Porteiro cadastrado', `Login: ${data.staff.username}\n\n${credentialMessage(staffName.trim() || 'O porteiro', data)}\n\nO acesso é só pelo navegador (web), no computador ou no celular da portaria.`, 'success');
    } catch (e) { show('Porteiro não cadastrado', e instanceof Error ? e.message : 'Tente novamente.', 'error'); }
    finally { setBusy(null); }
  };

  const resetStaff = async (item: Staff) => {
    if (!userToken) return;
    setBusy(item.id);
    try {
      const data = await apiRequest<Credential>(`/portaria/staff/${item.id}/access`, userToken, { method: 'POST', body: JSON.stringify({}) });
      await loadStaff();
      show('Novo acesso gerado', `Login: ${item.username}\n\n${credentialMessage(item.full_name || item.username, data)}`, 'success');
    } catch (e) { show('Acesso não gerado', e instanceof Error ? e.message : 'Tente novamente.', 'error'); }
    finally { setBusy(null); }
  };

  const toggleStaff = async (item: Staff) => {
    if (!userToken) return;
    setBusy(item.id);
    try {
      await apiRequest(`/portaria/staff/${item.id}`, userToken, { method: 'PATCH', body: JSON.stringify({ active: !item.active }) });
      await loadStaff();
      show(item.active ? 'Porteiro desativado' : 'Porteiro reativado', item.active ? 'O acesso foi cortado na hora.' : 'Gere um novo acesso para ele entrar de novo.', 'success');
    } catch (e) { show('Não foi possível atualizar', e instanceof Error ? e.message : 'Tente novamente.', 'error'); }
    finally { setBusy(null); }
  };

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'reservas', label: 'Reservas' },
    { key: 'encomendas', label: 'Encomendas' },
    ...(manager ? [{ key: 'porteiros' as Tab, label: 'Porteiros' }] : []),
  ];

  return <>
    <ScrollView contentContainerStyle={[styles.content, isDesktop && styles.desktop]} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
      <View>
        <Text style={styles.eyebrow}>PORTARIA</Text>
        <Text style={styles.title}>{user?.role === 'porteiro' ? `Olá, ${user?.fullName?.split(' ')[0] || 'porteiro'}` : 'Portaria'}</Text>
        <Text style={styles.subtitle}>Reservas das áreas comuns e encomendas dos moradores.</Text>
      </View>
      <View style={styles.tabs}>{tabs.map(item => <Pressable key={item.key} onPress={() => setTab(item.key)} style={[styles.tab, tab === item.key && styles.tabOn]}><Text style={[styles.tabText, tab === item.key && styles.tabTextOn]}>{item.label}{item.key === 'encomendas' && packageFilter === 'aguardando_retirada' && packages.length ? ` (${packages.length})` : ''}</Text></Pressable>)}</View>

      {tab === 'reservas' ? <>
        <View style={styles.chips}>
          {(['today', 'week', 'two_weeks'] as const).map(value => <Pressable key={value} onPress={() => setRange(value)} style={[styles.chip, range === value && styles.chipOn]}><Text style={[styles.chipText, range === value && styles.chipTextOn]}>{rangeLabels[value]}</Text></Pressable>)}
        </View>
        <Text style={styles.help}>Somente consulta. Aparecem as reservas aprovadas pela administração. "Aguardando pagamento" quer dizer que a taxa ainda não foi confirmada: em caso de dúvida, fale com a administração antes de liberar o espaço.</Text>
        {loadingReservations ? <ActivityIndicator color={colors.primary} /> : !reservationsEnabled ? <EmptyState title="Reservas desligadas" description="O módulo de reserva de espaços não está ativo neste condomínio." /> : reservations.length === 0 ? <EmptyState title="Nenhuma reserva" description={range === 'today' ? 'Não há reservas aprovadas para hoje.' : `Não há reservas aprovadas nos ${rangeLabels[range].toLowerCase()}.`} /> : reservations.map(item => {
          const open = openGuests[item.id];
          return <View key={item.id} style={styles.card}>
            <View style={styles.row}>
              <View style={styles.grow}><Text style={styles.cardTitle}>{item.space_name}</Text><Text style={styles.meta}>{dateTime(item.starts_at)} até {time(item.ends_at)}</Text></View>
              <Text style={[styles.badge, item.access_status === 'liberada' ? styles.badgeOk : styles.badgeWarn]}>{item.access_status === 'liberada' ? 'Liberada' : 'Aguardando pagamento'}</Text>
            </View>
            <Text style={styles.text}>{item.requester_name}{item.unit_label ? ` · ${item.unit_label}` : ''}</Text>
            {item.purpose ? <Text style={styles.text}>Finalidade: {item.purpose}</Text> : null}
            <Pressable disabled={!item.guests.length} onPress={() => setOpenGuests(current => ({ ...current, [item.id]: !current[item.id] }))}>
              <Text style={styles.text}>{item.guests.length ? `${item.guests.length} convidado(s) ${open ? '▲ ocultar lista' : '▼ ver lista'}` : 'Sem convidados externos'}</Text>
            </Pressable>
            {open ? item.guests.map((guest, index) => <Text key={`${guest.name}-${index}`} style={styles.guestLine}>{index + 1}. {guest.name}{guest.document ? ` · ${guest.document}` : ''}</Text>) : null}
          </View>;
        })}
      </> : null}

      {tab === 'encomendas' ? <>
        <Panel>
          <Text style={styles.panelTitle}>Registrar encomenda</Text>
          <Text style={styles.help}>Os moradores da unidade recebem o aviso no app e por e-mail na hora.</Text>
          <Text style={styles.label}>Unidade</Text>
          {/* Campo de seleção recolhido: a lista só abre ao tocar e fecha ao escolher. */}
          <Pressable onPress={() => { setUnitPickerOpen(open => !open); setUnitSearch(''); }} style={[styles.select, unitPickerOpen && styles.selectOpen]}>
            <View style={styles.grow}>
              <Text style={selectedUnit ? styles.selectValue : styles.selectPlaceholder}>{selectedUnit ? selectedUnit.label : 'Selecionar unidade'}</Text>
              {selectedUnit ? <Text style={styles.meta}>{selectedUnit.residents.length ? selectedUnit.residents.join(', ') : 'Sem morador com acesso ao sistema'}</Text> : null}
            </View>
            <Text style={styles.selectArrow}>{unitPickerOpen ? '▲' : '▼'}</Text>
          </Pressable>
          {unitPickerOpen ? <View style={styles.dropdown}>
            <TextInput style={styles.input} value={unitSearch} onChangeText={setUnitSearch} placeholder="Filtrar por unidade ou morador" autoFocus />
            <ScrollView style={styles.unitList} nestedScrollEnabled keyboardShouldPersistTaps="handled">
              {matchingUnits.map(unit => <Pressable key={unit.id} onPress={() => { setUnitId(unit.id); setUnitSearch(''); setUnitPickerOpen(false); }} style={({ pressed }) => [styles.unitOption, (pressed || unit.id === unitId) && styles.unitOptionPressed]}><Text style={styles.unitOptionLabel}>{unit.label}</Text><Text style={styles.meta} numberOfLines={1}>{unit.residents.length ? unit.residents.join(', ') : 'Sem morador com acesso ao sistema'}</Text></Pressable>)}
              {!matchingUnits.length ? <Text style={styles.help}>Nenhuma unidade encontrada.</Text> : null}
            </ScrollView>
          </View> : null}
          <Text style={styles.label}>Encomenda</Text>
          <TextInput style={styles.input} value={description} onChangeText={setDescription} maxLength={120} placeholder="Ex.: caixa média, envelope, pacote" />
          <Text style={styles.label}>Remetente ou transportadora (opcional)</Text>
          <TextInput style={styles.input} value={carrier} onChangeText={setCarrier} maxLength={80} placeholder="Ex.: Correios, Mercado Livre, Amazon" />
          <Text style={styles.label}>Nome na etiqueta (opcional)</Text>
          <TextInput style={styles.input} value={recipientName} onChangeText={setRecipientName} maxLength={120} placeholder="Ex.: Maria Silva" />
          <View style={styles.actions}><AppButton title="Registrar e avisar o morador" loading={busy === 'package'} onPress={() => void registerPackage()} /></View>
        </Panel>

        <View style={styles.chips}>
          {(['aguardando_retirada', 'retirada', 'cancelada', 'todas'] as const).map(value => <Pressable key={value} onPress={() => setPackageFilter(value)} style={[styles.chip, packageFilter === value && styles.chipOn]}><Text style={[styles.chipText, packageFilter === value && styles.chipTextOn]}>{value === 'todas' ? 'Todas' : packageLabels[value]}</Text></Pressable>)}
        </View>
        {packages.length === 0 ? <EmptyState title="Nenhuma encomenda" description={packageFilter === 'aguardando_retirada' ? 'Não há encomendas aguardando retirada.' : 'Nada por aqui.'} /> : packages.map(item => <View key={item.id} style={styles.card}>
          <View style={styles.row}>
            <View style={styles.grow}><Text style={styles.cardTitle}>{item.unit_label} · {item.description}</Text><Text style={styles.meta}>Recebida {dateTime(item.received_at)}{item.received_by_name ? ` por ${item.received_by_name}` : ''}{item.carrier ? ` · ${item.carrier}` : ''}{item.recipient_name ? ` · para ${item.recipient_name}` : ''}</Text></View>
            <Text style={[styles.badge, item.status === 'retirada' ? styles.badgeOk : item.status === 'cancelada' ? styles.badgeMuted : styles.badgeWarn]}>{packageLabels[item.status]}</Text>
          </View>
          {item.status === 'aguardando_retirada' ? <>
            <Text style={styles.meta}>{item.notified_count ? `${item.notified_count} morador(es) avisado(s).` : 'Unidade sem morador com acesso: avise por outro meio.'}</Text>
            <Text style={styles.label}>Quem está retirando</Text>
            <TextInput style={styles.input} value={pickupNames[item.id] || ''} onChangeText={value => setPickupNames(current => ({ ...current, [item.id]: value }))} placeholder="Nome de quem retirou" />
            {cancelOpen[item.id] ? <><Text style={styles.label}>Motivo do cancelamento</Text><TextInput style={styles.input} value={cancelReasons[item.id] || ''} onChangeText={value => setCancelReasons(current => ({ ...current, [item.id]: value }))} placeholder="Ex.: unidade errada, registro duplicado" /></> : null}
            <View style={styles.actions}>
              {cancelOpen[item.id] ? <AppButton title="Confirmar cancelamento" variant="danger" disabled={busy === item.id || (cancelReasons[item.id] || '').trim().length < 3} onPress={() => void cancelPackage(item)} /> : <AppButton title="Registrado por engano" variant="secondary" disabled={busy === item.id} onPress={() => setCancelOpen(current => ({ ...current, [item.id]: true }))} />}
              <AppButton title="Registrar retirada" loading={busy === item.id} disabled={(pickupNames[item.id] || '').trim().length < 2} onPress={() => void pickup(item)} />
            </View>
          </> : item.status === 'retirada' ? <Text style={styles.text}>Retirada {item.picked_up_at ? dateTime(item.picked_up_at) : ''} por {item.picked_up_by_name}{item.delivered_by_name ? ` (entregue por ${item.delivered_by_name})` : ''}</Text> : <Text style={styles.text}>Cancelada: {item.cancel_reason}</Text>}
        </View>)}
      </> : null}

      {tab === 'porteiros' && manager ? <>
        <Panel>
          <Text style={styles.panelTitle}>Cadastrar porteiro</Text>
          <Text style={styles.help}>Cada porteiro tem o próprio login, então dá para saber quem registrou cada encomenda. Não precisa de CPF nem de unidade. O acesso é só pelo navegador (web): o app da loja é só para moradores. O porteiro vê apenas a Portaria: reservas aprovadas (sem valores) e encomendas.</Text>
          <Text style={styles.label}>Nome completo</Text>
          <TextInput style={styles.input} value={staffName} onChangeText={setStaffName} maxLength={120} placeholder="Ex.: José da Silva" />
          <Text style={styles.label}>E-mail (vira o login e recebe o link para criar a senha)</Text>
          <TextInput style={styles.input} value={staffEmail} onChangeText={setStaffEmail} autoCapitalize="none" keyboardType="email-address" placeholder="jose@email.com" />
          <Text style={styles.label}>Nome de usuário (só se não tiver e-mail)</Text>
          <TextInput style={styles.input} value={staffUsername} onChangeText={value => setStaffUsername(value.toLowerCase().replace(/\s/g, ''))} autoCapitalize="none" placeholder="Ex.: jose.portaria" />
          <Text style={styles.help}>Sem e-mail, o sistema mostra uma senha temporária para você entregar ao porteiro.</Text>
          <View style={styles.actions}><AppButton title="Cadastrar porteiro" loading={busy === 'staff'} onPress={() => void createStaff()} /></View>
        </Panel>
        {staff.length === 0 ? <EmptyState title="Nenhum porteiro cadastrado" description="Cadastre o primeiro porteiro acima." /> : staff.map(item => <View key={item.id} style={[styles.card, !item.active && styles.inactive]}>
          <View style={styles.row}>
            <View style={styles.grow}><Text style={styles.cardTitle}>{item.full_name || item.username}</Text><Text style={styles.meta}>Login: {item.username}{item.email && item.email !== item.username ? ` · ${item.email}` : ''}</Text><Text style={styles.meta}>{item.last_login_at ? `Último acesso: ${dateTime(item.last_login_at)}` : 'Ainda não acessou'}</Text></View>
            <Text style={[styles.badge, item.active ? styles.badgeOk : styles.badgeMuted]}>{item.active ? 'Ativo' : 'Desativado'}</Text>
          </View>
          <View style={styles.actions}>
            <AppButton title={item.active ? 'Desativar' : 'Reativar'} variant={item.active ? 'danger' : 'secondary'} disabled={busy === item.id} onPress={() => void toggleStaff(item)} />
            {item.active ? <AppButton title="Gerar novo acesso" variant="secondary" loading={busy === item.id} onPress={() => void resetStaff(item)} /> : null}
          </View>
        </View>)}
      </> : null}
    </ScrollView>
    <AppDialog {...dialog} onClose={() => setDialog(current => ({ ...current, visible: false }))} />
  </>;
}

const styles = StyleSheet.create({
  content: { width: '100%', alignSelf: 'center', padding: 28, gap: 16, paddingBottom: 70 },
  desktop: { maxWidth: 950 },
  eyebrow: { color: colors.primary, fontSize: 14, fontWeight: '900', letterSpacing: 1 },
  title: { color: colors.ink, fontSize: 27, fontWeight: '900', marginTop: 5 },
  subtitle: { color: colors.muted, fontSize: 16, marginTop: 5 },
  tabs: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  tab: { paddingHorizontal: 18, paddingVertical: 11, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: '#fff' },
  tabOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tabText: { color: colors.ink, fontWeight: '900', fontSize: 15 },
  tabTextOn: { color: '#fff' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 20, paddingHorizontal: 13, paddingVertical: 8, backgroundColor: '#fff' },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { color: colors.ink, fontWeight: '800' },
  chipTextOn: { color: '#fff' },
  help: { color: colors.muted, fontSize: 14, lineHeight: 20, marginTop: 4 },
  panelTitle: { color: colors.ink, fontSize: 19, fontWeight: '900' },
  label: { color: colors.ink, fontWeight: '800', marginTop: 12, marginBottom: 6 },
  input: { minHeight: 48, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 12, fontSize: 16, color: colors.ink, backgroundColor: '#fff' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  card: { backgroundColor: '#fff', borderWidth: 1, borderColor: colors.border, borderRadius: layout.radius, padding: 17 },
  inactive: { opacity: 0.6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  grow: { flex: 1 },
  cardTitle: { color: colors.ink, fontSize: 16, fontWeight: '900' },
  meta: { color: colors.muted, fontSize: 13, marginTop: 4 },
  text: { color: '#445466', fontSize: 14, lineHeight: 20, marginTop: 8 },
  guestLine: { color: '#445466', fontSize: 14, lineHeight: 21, marginLeft: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8, fontSize: 12, fontWeight: '900', overflow: 'hidden' },
  badgeOk: { color: colors.green, backgroundColor: colors.softGreen },
  badgeWarn: { color: '#996500', backgroundColor: '#fff3d6' },
  badgeMuted: { color: colors.muted, backgroundColor: '#eef1f5' },
  selectedUnit: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.softBlue, borderRadius: 10, padding: 12 },
  unitOption: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 11, marginTop: 6, backgroundColor: '#fff' },
  unitOptionPressed: { borderColor: colors.primary, backgroundColor: colors.softBlue },
  unitList: { maxHeight: 260, marginTop: 6 },
  unitOptionLabel: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  select: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#fff' },
  selectOpen: { borderColor: colors.primary },
  selectValue: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  selectPlaceholder: { color: colors.muted, fontSize: 16 },
  selectArrow: { color: colors.muted, fontSize: 12 },
  dropdown: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 8, marginTop: 6, backgroundColor: '#f8fafc' },
  link: { color: colors.primary, fontWeight: '900', textDecorationLine: 'underline' },
});
