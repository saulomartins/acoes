import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Text, TextInput } from '../ui/text';
import { AppButton } from '../ui/components';
import { apiUpload, downloadAuthenticated } from '../api/client';
import { colors } from '../ui/theme';

// Lista de convidados da solicitação de reserva: digitar um a um, colar uma
// lista (do WhatsApp, do Excel...) ou importar a planilha-modelo. O total
// (você + convidados) não pode passar da capacidade do espaço, e a lista fica
// travada quando o espaço não aceita convidados de fora do condomínio.

export type Guest = { name: string; document: string | null };

const key = (name: string) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const clean = (value: string | undefined) => (value || '').replace(/\s+/g, ' ').trim();

// "Nome", "Nome; documento", "Nome, documento" ou colunas coladas do Excel.
export const parsePastedGuests = (text: string): Guest[] => {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const separator = lines.some(line => line.includes('\t')) ? '\t' : lines.some(line => line.includes(';')) ? ';' : ',';
  return lines
    .map(line => line.replace(/^\s*(\d+[.)-]|[-•*])\s*/, '').split(separator))
    .filter(([name]) => !/^(nome|nome completo|convidados?)$/i.test(clean(name)))
    .map(([name, document]) => ({ name: clean(name).slice(0, 120), document: clean(document).slice(0, 30) || null }))
    .filter(guest => guest.name.length >= 2);
};

type Props = {
  guests: Guest[];
  onChange: (guests: Guest[]) => void;
  capacity: number | null;
  allowsExternalGuests: boolean;
  token: string;
};

export default function ReservationGuestsEditor({ guests, onChange, capacity, allowsExternalGuests, token }: Props) {
  const [name, setName] = useState('');
  const [document, setDocument] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState<'template' | 'import' | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);

  if (!allowsExternalGuests) {
    return <View style={styles.locked}>
      <Text style={styles.lockedTitle}>Somente moradores</Text>
      <Text style={styles.lockedText}>Este espaço não permite convidados de fora do condomínio, por isso a lista de convidados fica bloqueada.{capacity ? ` Capacidade: até ${capacity} pessoas.` : ''}</Text>
    </View>;
  }

  const total = guests.length + 1;
  const over = capacity ? total > capacity : false;
  const room = capacity ? Math.max(capacity - 1 - guests.length, 0) : Infinity;

  // Junta novos nomes à lista, sem repetir e sem passar da capacidade.
  const merge = (incoming: Guest[], source: string) => {
    const seen = new Set(guests.map(guest => key(guest.name)));
    const fresh: Guest[] = []; let repeated = 0;
    for (const guest of incoming) {
      if (seen.has(key(guest.name))) { repeated += 1; continue; }
      seen.add(key(guest.name)); fresh.push(guest);
    }
    const accepted = Number.isFinite(room) ? fresh.slice(0, room) : fresh;
    const left = fresh.length - accepted.length;
    onChange([...guests, ...accepted]);
    const parts = [`${accepted.length} convidado(s) adicionado(s) ${source}`];
    if (repeated) parts.push(`${repeated} repetido(s) ignorado(s)`);
    if (left) parts.push(`${left} não entrou(aram): a capacidade é de ${capacity} pessoas contando você`);
    setMessage({ text: parts.join('; ') + '.', tone: left ? 'error' : 'info' });
    return accepted.length;
  };

  const addOne = () => {
    const guest = { name: clean(name), document: clean(document) || null };
    if (guest.name.length < 2) { setMessage({ text: 'Digite o nome do convidado.', tone: 'error' }); return; }
    if (guests.some(item => key(item.name) === key(guest.name))) { setMessage({ text: `"${guest.name}" já está na lista.`, tone: 'error' }); return; }
    if (room <= 0) { setMessage({ text: `Capacidade atingida: até ${capacity} pessoas contando você.`, tone: 'error' }); return; }
    onChange([...guests, guest]); setName(''); setDocument(''); setMessage(null);
  };

  const addPasted = () => {
    const list = parsePastedGuests(pasted);
    if (!list.length) { setMessage({ text: 'Nenhum nome encontrado. Coloque um convidado por linha.', tone: 'error' }); return; }
    merge(list, 'da lista colada'); setPasted(''); setPasteOpen(false);
  };

  const downloadTemplate = async () => {
    setBusy('template'); setMessage(null);
    try { await downloadAuthenticated('/space-reservations/guests/template', token, 'modelo-lista-de-convidados.xlsx', { awaitCompletion: true }); }
    catch (error) { setMessage({ text: error instanceof Error ? error.message : 'Não foi possível baixar o modelo.', tone: 'error' }); }
    finally { setBusy(null); }
  };

  const importSheet = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv', 'text/comma-separated-values', 'application/vnd.ms-excel', 'text/plain'],
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    const asset = result.assets[0];
    const file = Platform.OS === 'web' && asset.file ? asset.file : { uri: asset.uri, name: asset.name, mimeType: asset.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    setBusy('import'); setMessage(null);
    try {
      const response = await apiUpload<{ guests: Guest[]; issues: string[] }>('/space-reservations/guests/import', token, file);
      merge(response.guests, 'da planilha');
      if (response.issues.length) setMessage(current => ({ text: `${current?.text || ''} Linhas ignoradas: ${response.issues.slice(0, 3).join(' ')}${response.issues.length > 3 ? ` (+${response.issues.length - 3})` : ''}`.trim(), tone: 'error' }));
    } catch (error) { setMessage({ text: error instanceof Error ? error.message : 'Não foi possível importar a planilha.', tone: 'error' }); }
    finally { setBusy(null); }
  };

  return <View>
    <View style={[styles.counter, over && styles.counterOver]}>
      <Text style={[styles.counterText, over && styles.counterTextOver]}>
        {capacity ? `${total} de ${capacity} pessoas` : `${total} pessoa(s)`} · você + {guests.length} convidado(s)
      </Text>
      {capacity && !over ? <Text style={styles.counterHint}>{room === 0 ? 'Capacidade atingida.' : `Ainda cabem ${room} convidado(s).`}</Text> : null}
      {over ? <Text style={styles.counterHint}>Acima da capacidade: remova {total - (capacity || 0)} convidado(s).</Text> : null}
    </View>

    <Text style={styles.label}>Adicionar convidado</Text>
    <View style={styles.addRow}>
      <TextInput style={[styles.input, styles.nameInput]} value={name} onChangeText={setName} placeholder="Nome completo" onSubmitEditing={addOne} returnKeyType="done" maxLength={120} />
      <TextInput style={[styles.input, styles.doc]} value={document} onChangeText={setDocument} placeholder="RG/CPF (opcional)" onSubmitEditing={addOne} maxLength={30} />
    </View>
    <View style={styles.actions}>
      <AppButton title="Adicionar" variant="secondary" onPress={addOne} disabled={room <= 0} />
    </View>

    <View style={styles.tools}>
      <Pressable style={styles.tool} onPress={() => setPasteOpen(open => !open)}><Text style={styles.toolText}>{pasteOpen ? 'Fechar colar lista' : 'Colar uma lista'}</Text></Pressable>
      <Pressable style={styles.tool} onPress={importSheet} disabled={busy !== null}><Text style={styles.toolText}>{busy === 'import' ? 'Importando...' : 'Importar planilha'}</Text></Pressable>
      <Pressable style={styles.tool} onPress={downloadTemplate} disabled={busy !== null}><Text style={styles.toolText}>{busy === 'template' ? 'Baixando...' : 'Baixar modelo de planilha'}</Text></Pressable>
    </View>

    {pasteOpen ? <View>
      <Text style={styles.help}>Cole os nomes, um por linha. Pode vir do WhatsApp, de uma nota ou das colunas do Excel. Para incluir o documento, use "Nome; documento".</Text>
      <TextInput style={[styles.input, styles.multi]} value={pasted} onChangeText={setPasted} multiline placeholder={'Ana Souza; 12.345.678-9\nBruno Reis\nCarla Dias'} />
      <View style={styles.actions}><AppButton title="Adicionar nomes à lista" onPress={addPasted} disabled={!pasted.trim()} /></View>
    </View> : null}

    {message ? <Text style={[styles.message, message.tone === 'error' && styles.messageError]}>{message.text}</Text> : null}

    {guests.length ? <View style={styles.list}>
      {guests.map((guest, index) => <View key={`${guest.name}-${index}`} style={styles.guest}>
        <Text style={styles.guestIndex}>{index + 1}.</Text>
        <View style={styles.grow}>
          <Text style={styles.guestName}>{guest.name}</Text>
          {guest.document ? <Text style={styles.guestDoc}>{guest.document}</Text> : null}
        </View>
        <Pressable onPress={() => onChange(guests.filter((_, i) => i !== index))} accessibilityLabel={`Remover ${guest.name}`} hitSlop={8}><Text style={styles.remove}>Remover</Text></Pressable>
      </View>)}
      <Pressable onPress={() => { onChange([]); setMessage(null); }} style={styles.clear}><Text style={styles.remove}>Limpar lista</Text></Pressable>
    </View> : <Text style={styles.help}>Nenhum convidado na lista. Se ninguém de fora vier, pode deixar em branco.</Text>}
  </View>;
}

const styles = StyleSheet.create({
  locked: { backgroundColor: '#f4f6f8', borderRadius: 10, padding: 14, marginTop: 6, borderWidth: 1, borderColor: colors.border },
  lockedTitle: { color: colors.ink, fontWeight: '900', fontSize: 15 },
  lockedText: { color: colors.muted, fontSize: 14, lineHeight: 20, marginTop: 4 },
  counter: { backgroundColor: colors.softBlue, borderRadius: 10, padding: 12, marginTop: 6 },
  counterOver: { backgroundColor: '#fff0f0' },
  counterText: { color: colors.primaryDark, fontWeight: '900', fontSize: 15 },
  counterTextOver: { color: colors.red },
  counterHint: { color: colors.muted, fontSize: 13, marginTop: 3 },
  label: { color: colors.ink, fontWeight: '800', marginTop: 12, marginBottom: 6 },
  help: { color: colors.muted, fontSize: 14, lineHeight: 20, marginTop: 8 },
  addRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  input: { minHeight: 50, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 12, fontSize: 16, color: colors.ink, backgroundColor: '#fff' },
  multi: { minHeight: 120, paddingTop: 12, textAlignVertical: 'top', marginTop: 8 },
  grow: { flex: 1, minWidth: 180 },
  nameInput: { flexGrow: 2, flexBasis: 220 },
  doc: { flexGrow: 1, flexBasis: 170 },
  actions: { alignSelf: 'flex-end', minWidth: 160, marginTop: 10 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  tool: { borderWidth: 1, borderColor: colors.primary, borderRadius: 20, paddingHorizontal: 13, paddingVertical: 9, backgroundColor: '#fff' },
  toolText: { color: colors.primaryDark, fontWeight: '800', fontSize: 13 },
  message: { color: colors.primaryDark, fontSize: 14, lineHeight: 20, marginTop: 10 },
  messageError: { color: colors.red },
  list: { marginTop: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, overflow: 'hidden' },
  guest: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: '#fff' },
  guestIndex: { color: colors.muted, fontWeight: '800', width: 28 },
  guestName: { color: colors.ink, fontWeight: '800', fontSize: 15 },
  guestDoc: { color: colors.muted, fontSize: 13, marginTop: 2 },
  remove: { color: colors.red, fontWeight: '800', fontSize: 13 },
  clear: { alignSelf: 'flex-end', padding: 12 },
});
