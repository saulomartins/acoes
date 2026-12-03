import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Text, TextInput } from '../ui/text';
import { apiFormUpload, apiRequest, apiUpload, openAuthenticatedFile } from '../api/client';
import { AppButton, AppDialog, Panel } from '../ui/components';
import { colors } from '../ui/theme';

// "Comprovantes do mês" da prestação de contas (síndico/subsíndico): nota
// fiscal, recibo, comprovante de pagamento etc. guardados na hora em que
// chegam. No fechamento do mês, "Usar comprovantes do mês" (no formulário da
// prestação) transforma cada um em despesa já preenchida. Ver
// api/src/routes/accountabilityDocumentRoutes.ts.

export type AccountabilityDocument = {
  id: string;
  doc_type: string;
  document_date: string;
  reference_month: string;
  provider: string;
  provider_document: string | null;
  amount_cents: number;
  description: string | null;
  file_name: string;
  mime_type: string;
  expense_id: string | null;
  attachment_kind: 'receipt' | 'proof' | null;
  uploaded_by_name: string | null;
  linked_report_month: string | null;
  linked_expense_provider: string | null;
};
type MonthSummary = { referenceMonth: string; total: number; pending: number; amountCents: number };
type PickedFile = File | { uri: string; name: string; mimeType?: string };

export const DOC_TYPES: Array<{ key: string; label: string }> = [
  { key: 'nota_fiscal', label: 'Nota fiscal' },
  { key: 'recibo', label: 'Recibo' },
  { key: 'comprovante_pagamento', label: 'Comprovante de pagamento' },
  { key: 'orcamento', label: 'Orçamento' },
  { key: 'outro', label: 'Outro' },
];
export const docTypeLabel = (key: string) => DOC_TYPES.find(item => item.key === key)?.label || key;

const brl = (cents: number) => (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const maskMoney = (value: string) => brl(Number(value.replace(/\D/g, '')) || 0);
const moneyToCents = (value: string) => Number(value.replace(/\D/g, '')) || 0;
const maskDate = (value: string) => value.replace(/\D/g, '').slice(0, 8).replace(/^(\d{2})(\d)/, '$1/$2').replace(/^(\d{2})\/(\d{2})(\d)/, '$1/$2/$3');
const brToIso = (value: string) => { const m = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const isoToBr = (value: string) => { const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
const monthLabel = (value: string) => { const m = String(value || '').match(/^(\d{4})-(\d{2})/); return m ? `${m[2]}/${m[1]}` : value; };
const currentMonth = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`; };
const todayBr = () => { const now = new Date(); return `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`; };
const shiftMonth = (month: string, delta: number) => { const [y, m] = month.split('-').map(Number); const date = new Date(y, m - 1 + delta, 1); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`; };

type Form = { id: string | null; docType: string; date: string; provider: string; providerDocument: string; amount: string; description: string; file: PickedFile | null; fileName: string };
const emptyForm = (): Form => ({ id: null, docType: 'nota_fiscal', date: todayBr(), provider: '', providerDocument: '', amount: brl(0), description: '', file: null, fileName: '' });

// refreshKey: a tela da prestação muda o valor depois de salvar, para a lista
// mostrar na hora quais comprovantes entraram na prestação.
export default function AccountabilityDocuments({ userToken, refreshKey = 0 }: { userToken: string; refreshKey?: number }) {
  const [month, setMonth] = useState(currentMonth());
  const [documents, setDocuments] = useState<AccountabilityDocument[]>([]);
  const [months, setMonths] = useState<MonthSummary[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [readMessage, setReadMessage] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<{ title: string; message: string; label: string; action: () => Promise<void> } | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await apiRequest<{ documents: AccountabilityDocument[]; months: MonthSummary[] }>(`/accountability-documents?referenceMonth=${month}`, userToken);
      setDocuments(response.documents); setMonths(response.months);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Falha ao carregar os comprovantes.'); }
  }, [month, userToken]);
  useEffect(() => { void load(); }, [load, refreshKey]);

  const totals = useMemo(() => ({
    amount: documents.reduce((sum, doc) => sum + Number(doc.amount_cents), 0),
    pending: documents.filter(doc => !doc.expense_id).length,
  }), [documents]);

  const set = (key: keyof Form, value: any) => setForm(current => current ? { ...current, [key]: value } : current);

  // Escolheu o arquivo: se for PDF, tenta ler a nota e preenche o que estiver vazio.
  const useFile = async (file: PickedFile, name: string) => {
    setForm(current => current ? { ...current, file, fileName: name } : current);
    setReadMessage(''); setReading(true);
    try {
      const response = await apiUpload<{ suggestion: { docType?: string; provider?: string; providerDocument?: string; documentDate?: string; amountCents?: number; description?: string }; message: string }>('/accountability-documents/parse', userToken, file);
      const s = response.suggestion;
      setForm(current => current ? {
        ...current,
        docType: s.docType || current.docType,
        provider: current.provider || s.provider || '',
        providerDocument: current.providerDocument || s.providerDocument || '',
        date: s.documentDate ? isoToBr(s.documentDate) : current.date,
        amount: moneyToCents(current.amount) === 0 && s.amountCents ? brl(s.amountCents) : current.amount,
        description: current.description || s.description || '',
      } : current);
      setReadMessage(response.message);
    } catch { setReadMessage('Não foi possível ler o arquivo. Preencha os campos.'); }
    finally { setReading(false); }
  };
  const pickWeb = (event: any) => { const file = event?.target?.files?.[0] as File | undefined; if (file) void useFile(file, file.name); };
  const pickNative = async () => {
    const result = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'], copyToCacheDirectory: true });
    if (result.canceled) return;
    const asset = result.assets[0];
    void useFile({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType || 'application/pdf' }, asset.name);
  };

  const save = async () => {
    if (!form) return;
    const documentDate = brToIso(form.date);
    if (!form.id && !form.file) { setError('Anexe o arquivo do comprovante (PDF ou foto).'); return; }
    if (!documentDate) { setError('Informe a data no formato DD/MM/AAAA.'); return; }
    if (!form.provider.trim()) { setError('Informe o fornecedor ou prestador.'); return; }
    if (moneyToCents(form.amount) <= 0) { setError('Informe o valor.'); return; }
    const fields = { docType: form.docType, documentDate, provider: form.provider.trim(), providerDocument: form.providerDocument.trim(), amountCents: String(moneyToCents(form.amount)), description: form.description.trim() };
    setBusy(true); setError('');
    try {
      const response = form.id
        ? await apiRequest<{ message: string }>(`/accountability-documents/${form.id}`, userToken, { method: 'PATCH', body: JSON.stringify(fields) })
        : await apiFormUpload<{ message: string }>('/accountability-documents', userToken, fields, form.file!);
      setNotice(response.message); setForm(null); setReadMessage('');
      setMonth(documentDate.slice(0, 7));
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Falha ao guardar o comprovante.'); }
    finally { setBusy(false); }
  };

  const edit = (doc: AccountabilityDocument) => setForm({ id: doc.id, docType: doc.doc_type, date: isoToBr(doc.document_date), provider: doc.provider, providerDocument: doc.provider_document || '', amount: brl(Number(doc.amount_cents)), description: doc.description || '', file: null, fileName: doc.file_name });
  const view = (doc: AccountabilityDocument) => openAuthenticatedFile(`/accountability-documents/${doc.id}/file`, userToken, doc.file_name, doc.mime_type).catch(reason => setError(reason instanceof Error ? reason.message : 'Falha ao abrir o comprovante.'));
  const remove = (doc: AccountabilityDocument) => setConfirm({
    title: 'Excluir comprovante?', label: 'Excluir',
    message: `${docTypeLabel(doc.doc_type)} de ${doc.provider} (${brl(Number(doc.amount_cents))}). O arquivo também é apagado do Google Drive do condomínio.`,
    action: async () => { await apiRequest(`/accountability-documents/${doc.id}`, userToken, { method: 'DELETE' }); setNotice('Comprovante excluído.'); await load(); },
  });
  const unlink = (doc: AccountabilityDocument) => setConfirm({
    title: 'Retirar da prestação de contas?', label: 'Retirar',
    message: `O comprovante de ${doc.provider} deixa de ser anexo da despesa "${doc.linked_expense_provider}" (prestação de ${monthLabel(doc.linked_report_month || '')}) e volta para "aguardando prestação". O arquivo continua guardado.`,
    action: async () => { const r = await apiRequest<{ message: string }>(`/accountability-documents/${doc.id}/unlink`, userToken, { method: 'POST' }); setNotice(r.message); await load(); },
  });

  return (
    <Panel>
      <Text style={s.heading}>Comprovantes do mês</Text>
      <Text style={s.hint}>Guarde nota fiscal, recibo e comprovante de pagamento assim que receber. No fechamento, use "Usar comprovantes do mês" no formulário da prestação para transformar cada um em despesa. Enquanto não entram numa prestação, só síndico e subsíndico veem. Os arquivos ficam no Google Drive do condomínio.</Text>
      <View style={s.monthRow}>
        <Pressable onPress={() => setMonth(shiftMonth(month, -1))} style={s.monthArrow}><Text style={s.monthArrowText}>‹</Text></Pressable>
        <Text style={s.monthTitle}>{monthLabel(month)}</Text>
        <Pressable onPress={() => setMonth(shiftMonth(month, 1))} style={s.monthArrow}><Text style={s.monthArrowText}>›</Text></Pressable>
        <View style={s.grow} />
        <View style={s.addButton}><AppButton title="+ Adicionar comprovante" onPress={() => { setForm(emptyForm()); setReadMessage(''); setError(''); setNotice(''); }} disabled={busy} /></View>
      </View>
      {months.length ? <View style={s.chips}>{months.slice(0, 8).map(item => <Pressable key={item.referenceMonth} onPress={() => setMonth(item.referenceMonth)} style={[s.chip, item.referenceMonth === month && s.chipOn]}><Text style={[s.chipText, item.referenceMonth === month && s.chipTextOn]}>{monthLabel(item.referenceMonth)} · {item.total}{item.pending ? ` (${item.pending} pend.)` : ''}</Text></Pressable>)}</View> : null}
      <View style={s.summary}><Text style={s.summaryText}>{documents.length} comprovante(s) · total {brl(totals.amount)}</Text>{totals.pending ? <Text style={s.pendingText}>{totals.pending} aguardando prestação</Text> : documents.length ? <Text style={s.okText}>Todos já estão numa prestação</Text> : null}</View>
      {error && !form ? <Text style={s.error}>{error}</Text> : null}
      {notice ? <Text style={s.notice}>{notice}</Text> : null}
      {documents.length === 0 ? <Text style={s.empty}>Nenhum comprovante guardado em {monthLabel(month)}.</Text> : documents.map(doc => (
        <View key={doc.id} style={s.item}>
          <View style={s.grow}>
            <Text style={s.itemTitle}>{doc.provider} · {brl(Number(doc.amount_cents))}</Text>
            <Text style={s.itemMeta}>{docTypeLabel(doc.doc_type)} · {isoToBr(doc.document_date)}{doc.provider_document ? ` · ${doc.provider_document}` : ''}{doc.description ? ` · ${doc.description}` : ''}</Text>
            {doc.expense_id
              ? <Text style={s.linked}>✓ Na prestação de {monthLabel(doc.linked_report_month || '')} · despesa "{doc.linked_expense_provider}" ({doc.attachment_kind === 'proof' ? 'comprovante' : 'recibo'})</Text>
              : <Text style={s.pendingBadge}>Aguardando prestação</Text>}
          </View>
          <View style={s.itemActions}>
            <Pressable onPress={() => view(doc)}><Text style={s.link}>Ver arquivo</Text></Pressable>
            <Pressable onPress={() => edit(doc)}><Text style={s.link}>Editar</Text></Pressable>
            {doc.expense_id ? <Pressable onPress={() => unlink(doc)}><Text style={s.remove}>Retirar da prestação</Text></Pressable> : <Pressable onPress={() => remove(doc)}><Text style={s.remove}>Excluir</Text></Pressable>}
          </View>
        </View>
      ))}

      <Modal visible={!!form} transparent animationType="fade" onRequestClose={() => setForm(null)}>
        <View style={s.overlay}>
          <View style={s.modal}>
            {form ? <ScrollView contentContainerStyle={s.modalBody} keyboardShouldPersistTaps="handled">
              <Text style={s.modalTitle}>{form.id ? 'Editar comprovante' : 'Adicionar comprovante'}</Text>
              {!form.id ? <>
                <Text style={s.label}>Arquivo (PDF ou foto, até 10 MB)</Text>
                {Platform.OS === 'web' ? <View style={s.fileRow}>
                  {React.createElement('input' as any, { type: 'file', accept: 'application/pdf,image/jpeg,image/png,image/webp', onChange: pickWeb, disabled: busy, style: { display: 'block', width: '100%', marginBottom: 6 } })}
                  <Text style={s.hint}>No celular, o seletor também oferece tirar foto com a câmera.</Text>
                </View> : <Pressable onPress={pickNative} style={s.picker}><Text style={s.link}>{form.fileName || 'Selecionar arquivo'}</Text></Pressable>}
                {reading ? <Text style={s.hint}>Lendo o arquivo...</Text> : readMessage ? <Text style={s.readMessage}>{readMessage}</Text> : null}
              </> : <Text style={s.hint}>Arquivo: {form.fileName}. Para trocar o arquivo, exclua e adicione de novo.</Text>}
              <Text style={s.label}>Tipo</Text>
              <View style={s.chips}>{DOC_TYPES.map(type => <Pressable key={type.key} onPress={() => set('docType', type.key)} style={[s.chip, form.docType === type.key && s.chipOn]}><Text style={[s.chipText, form.docType === type.key && s.chipTextOn]}>{type.label}</Text></Pressable>)}</View>
              <View style={s.grid}>
                <View style={s.field}><Text style={s.label}>Data</Text><TextInput value={form.date} onChangeText={value => set('date', maskDate(value))} placeholder="DD/MM/AAAA" keyboardType="number-pad" maxLength={10} style={s.input} /></View>
                <View style={s.field}><Text style={s.label}>Valor</Text><TextInput value={form.amount} onChangeText={value => set('amount', maskMoney(value))} keyboardType="number-pad" style={s.input} /></View>
              </View>
              <Text style={s.label}>Fornecedor ou prestador</Text>
              <TextInput value={form.provider} onChangeText={value => set('provider', value)} placeholder="Ex.: Eletro Forte Materiais Elétricos" style={s.input} />
              <Text style={s.label}>CNPJ ou CPF (opcional)</Text>
              <TextInput value={form.providerDocument} onChangeText={value => set('providerDocument', value)} placeholder="00.000.000/0000-00" style={s.input} />
              <Text style={s.label}>Descrição (opcional)</Text>
              <TextInput value={form.description} onChangeText={value => set('description', value)} placeholder="Ex.: troca de lâmpadas da garagem" style={s.input} />
              {error ? <Text style={s.error}>{error}</Text> : null}
              <View style={s.modalActions}>
                <Pressable onPress={() => setForm(null)} style={s.cancel}><Text style={s.cancelText}>Cancelar</Text></Pressable>
                <View style={s.addButton}><AppButton title={busy ? 'Salvando...' : 'Guardar comprovante'} onPress={save} disabled={busy || reading} /></View>
              </View>
            </ScrollView> : null}
          </View>
        </View>
      </Modal>
      <AppDialog visible={!!confirm} title={confirm?.title || ''} message={confirm?.message || ''} tone="error" confirmLabel={confirm?.label} cancelLabel="Voltar"
        onConfirm={async () => { const action = confirm?.action; setConfirm(null); if (!action) return; try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível concluir.'); } }}
        onClose={() => setConfirm(null)} />
    </Panel>
  );
}

// Lista de comprovantes pendentes de um mês, para escolher quais usar
// (formulário da prestação) ou qual anexar a uma despesa já salva.
export function PendingDocumentsPicker({ visible, userToken, referenceMonth, multiple, onClose, onConfirm, title }: {
  visible: boolean; userToken: string; referenceMonth: string; multiple: boolean; title: string;
  onClose: () => void; onConfirm: (docs: AccountabilityDocument[]) => void;
}) {
  const [docs, setDocs] = useState<AccountabilityDocument[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!visible) return;
    setSelected([]); setError(''); setLoading(true);
    apiRequest<{ documents: AccountabilityDocument[] }>(`/accountability-documents?status=pending${/^\d{4}-\d{2}$/.test(referenceMonth) ? `&referenceMonth=${referenceMonth}` : ''}`, userToken)
      .then(response => { setDocs(response.documents); if (multiple) setSelected(response.documents.map(doc => doc.id)); })
      .catch(reason => setError(reason instanceof Error ? reason.message : 'Falha ao carregar os comprovantes.'))
      .finally(() => setLoading(false));
  }, [visible, referenceMonth, userToken, multiple]);
  const toggle = (id: string) => setSelected(current => multiple ? (current.includes(id) ? current.filter(item => item !== id) : [...current, id]) : [id]);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.overlay}>
        <View style={s.modal}>
          <ScrollView contentContainerStyle={s.modalBody}>
            <Text style={s.modalTitle}>{title}</Text>
            <Text style={s.hint}>Comprovantes de {monthLabel(referenceMonth)} que ainda não estão em nenhuma prestação.</Text>
            {loading ? <Text style={s.hint}>Carregando...</Text> : null}
            {error ? <Text style={s.error}>{error}</Text> : null}
            {!loading && !docs.length ? <Text style={s.empty}>Nenhum comprovante pendente neste mês.</Text> : null}
            {docs.map(doc => {
              const on = selected.includes(doc.id);
              return <Pressable key={doc.id} onPress={() => toggle(doc.id)} style={[s.pickItem, on && s.pickItemOn]}>
                <View style={[s.check, on && s.checkOn]}>{on ? <Text style={s.checkMark}>✓</Text> : null}</View>
                <View style={s.grow}>
                  <Text style={s.itemTitle}>{doc.provider} · {brl(Number(doc.amount_cents))}</Text>
                  <Text style={s.itemMeta}>{docTypeLabel(doc.doc_type)} · {isoToBr(doc.document_date)}{doc.description ? ` · ${doc.description}` : ''}</Text>
                </View>
              </Pressable>;
            })}
            <View style={s.modalActions}>
              <Pressable onPress={onClose} style={s.cancel}><Text style={s.cancelText}>Cancelar</Text></Pressable>
              <View style={s.addButton}><AppButton title={multiple ? `Usar ${selected.length} comprovante(s)` : 'Anexar'} onPress={() => onConfirm(docs.filter(doc => selected.includes(doc.id)))} disabled={!selected.length} /></View>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  heading: { fontSize: 19, fontWeight: '900', color: colors.ink, marginBottom: 6 },
  hint: { color: colors.muted, fontSize: 13, lineHeight: 18, marginBottom: 8 },
  grow: { flex: 1 },
  monthRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 4 },
  monthArrow: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  monthArrowText: { fontSize: 20, fontWeight: '900', color: colors.primary, marginTop: -2 },
  monthTitle: { fontSize: 18, fontWeight: '900', color: colors.ink, minWidth: 80, textAlign: 'center' },
  addButton: { minWidth: 200 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: 10 },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: '#fff' },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.softBlue },
  chipText: { color: colors.muted, fontWeight: '800', fontSize: 13 },
  chipTextOn: { color: colors.primaryDark },
  summary: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, padding: 12, backgroundColor: '#f1f5fb', borderRadius: 8, marginBottom: 8 },
  summaryText: { fontWeight: '900', color: colors.ink },
  pendingText: { fontWeight: '900', color: '#92400e' },
  okText: { fontWeight: '900', color: colors.green },
  empty: { color: colors.muted, marginVertical: 12 },
  item: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 12 },
  itemTitle: { fontWeight: '900', color: colors.ink, fontSize: 15 },
  itemMeta: { color: colors.muted, fontSize: 13, marginTop: 2 },
  linked: { color: colors.green, fontWeight: '800', fontSize: 12.5, marginTop: 4 },
  pendingBadge: { alignSelf: 'flex-start', marginTop: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, backgroundColor: '#fef3c7', color: '#92400e', fontSize: 12, fontWeight: '800', overflow: 'hidden' },
  itemActions: { gap: 6, alignItems: 'flex-end' },
  link: { color: colors.primary, fontWeight: '900' },
  remove: { color: colors.red, fontWeight: '800' },
  error: { color: colors.red, fontWeight: '700', marginVertical: 6 },
  notice: { color: colors.green, fontWeight: '700', marginVertical: 6 },
  readMessage: { color: colors.primaryDark, fontWeight: '700', marginBottom: 8, backgroundColor: colors.softBlue, padding: 8, borderRadius: 8 },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  modal: { backgroundColor: '#fff', borderRadius: 16, width: '100%', maxWidth: 560, maxHeight: '92%' },
  modalBody: { padding: 20, gap: 4 },
  modalTitle: { fontSize: 20, fontWeight: '900', color: colors.ink, marginBottom: 8 },
  label: { color: colors.muted, fontWeight: '700', marginTop: 8, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, minHeight: 44, paddingHorizontal: 10, backgroundColor: '#fff' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  field: { flexGrow: 1, minWidth: 160 },
  fileRow: { marginBottom: 4 },
  picker: { minHeight: 44, borderWidth: 1, borderColor: colors.primary, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.softBlue, marginBottom: 6 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 12, marginTop: 16, flexWrap: 'wrap' },
  cancel: { paddingHorizontal: 14, paddingVertical: 12 },
  cancelText: { color: colors.muted, fontWeight: '900' },
  pickItem: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10, marginTop: 8 },
  pickItemOn: { borderColor: colors.primary, backgroundColor: colors.softBlue },
  check: { width: 22, height: 22, borderRadius: 5, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  checkOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkMark: { color: '#fff', fontWeight: '900' },
});
