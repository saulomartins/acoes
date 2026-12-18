import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../ui/text';
import * as DocumentPicker from 'expo-document-picker';
import { apiFormUpload, apiRequest, apiUpload, openAuthenticatedFile } from '../api/client';
import { AuthContext } from '../context/AuthContext';
import { AppButton, AppDialog, EmptyState, summaryLabelProps, summaryValueProps } from '../ui/components';
import { colors } from '../ui/theme';
import { useBreakpoint } from '../ui/responsive';
import { brazilianDateToIso, formatBrazilianDate, formatBrazilianMonth, maskBrazilianDate } from '../utils/date';
import FeatureTour, { type TourStep } from '../ui/FeatureTour';
import { useSectionTour } from '../ui/useSectionTour';
import TourButton from '../ui/TourButton';

type Person = { id: string; full_name: string | null; username: string; unit: string | null };
type DebtAdjustment = {
  id: string;
  type: 'edit' | 'partial_payment' | 'delete';
  amountCents: number | null;
  previousAmountCents: number | null;
  previousDueDate: string | null;
  previousStatus: string | null;
  reason: string;
  createdAt: string;
  createdBy: string | null;
};
type DebtRow = {
  id: string;
  payerId: string;
  referenceMonth: string;
  principalCents: number;
  dueDate: string;
  daysLate: number;
  status: string;
  fineCents: number;
  interestCents: number;
  updatedTotalCents: number;
  open: boolean;
  paidAt: string | null;
  payerName?: string;
  payerUnit?: string | null;
  payerRole?: string | null;
  frozenByAgreement?: boolean;
  invoiceType?: string;
  negotiationType?: string | null;
  judicialProcessNumber?: string | null;
  externalId?: string | null;
  inAgreement?: boolean;
  adjustments?: DebtAdjustment[];
  ownedElsewhere?: boolean;
};
type PaymentCorrection = { id:string;fromNumber:number;toNumber:number;reason:string;receiptFileName:string|null;receiptMimeType:string|null;createdAt:string;createdBy:string|null;replacedInvoiceStatus:string|null };
type ReceiptFile = File|{uri:string;name:string;mimeType?:string};
type Agreement = { id:string;status:string;debtor_name:string;apartment:string;original_total_cents:number;negotiated_total_cents:number;paid_before_cents?:number;discount_cents?:number;legacy_invoice_id?:string|null;installment_count:number;first_due_date:string;valid_until:string|null;sent_at:string|null;accepted_at:string|null;breached_at:string|null;breach_reason:string|null;notes:string|null;cancellation_reason:string|null;overdue_alerts?:Array<{kind:'taxa'|'parcela';dueDate:string;amountCents:number}>;judicial?:boolean;judicial_process_number?:string|null;payment_corrections?:PaymentCorrection[];installments:Array<{id:string;number:number;amountCents:number;dueDate:string;invoiceId:string|null;status:string|null;canceledAt?:string|null;cancellationReason?:string|null}>;items:Array<{invoiceId:string;referenceMonth:string;dueDate:string;principalCents:number;fineCents:number;interestCents:number;frozenTotalCents:number;frozenAt:string}> };
type DebtData = {
  // Proprietário que não mora e só acompanha: cada apartamento aparece pelo
  // responsável financeiro (unitResponsibles), não pela pessoa logada.
  monitorOnly?: boolean;
  unitResponsibles?: Array<{ unit: string; name: string | null; role: string | null }>;
  scope: 'person' | 'condominium';
  person: Person & { cpf: string };
  asOf: string;
  rules: { finePercent: number; dailyInterestPercent: number; fineType: string; interestType: string; legalBasis: string };
  rows: DebtRow[];
  totals: { principalCents: number; fineCents: number; interestCents: number; updatedTotalCents: number; openCount: number };
};
type PersonGroup = {
  payerId: string;
  payerName: string;
  payerRole: string;
  rows: DebtRow[];
  openCount: number;
  updatedTotalCents: number;
};
type UnitGroup = {
  unit: string;
  people: PersonGroup[];
  openCount: number;
  updatedTotalCents: number;
};

const money = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const percent = (value: number) => value.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 4 });
const maskCurrency = (value: string) => money(Number(value.replace(/\D/g, '') || 0));
const currencyToCents = (value: string) => Number(value.replace(/\D/g, '') || 0);
const todayIso = () => {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
};
const situation = (row: DebtRow) => row.status === 'paid' ? 'Pago' : row.daysLate > 0 ? 'Em atraso' : 'Em aberto';
const roleLabel = (role: string) => role === 'proprietario' ? 'Proprietário' : role === 'inquilino' ? 'Inquilino' : role === 'responsavel_financeiro' ? 'Responsável financeiro' : role ? role : 'Morador';
const agreementStatus:Record<string,string>={draft:'Rascunho',sent:'Aguardando seu aceite',accepted:'Aceito · aguardando boletos',active:'Acordo ativo',at_risk:'Acordo sob risco',breached:'Acordo rompido',settled:'Acordo quitado',rejected:'Proposta recusada',expired:'Proposta expirada',canceled:'Proposta cancelada'};
// 'sent' muda de texto conforme quem lê e o tipo do acordo: o acordo judicial
// dispensa o aceite, e para o síndico quem aceita é o responsável, não ele.
const agreementStatusLabel=(agreement:Agreement,manager:boolean)=>agreement.status!=='sent'?(agreementStatus[agreement.status]||agreement.status):agreement.judicial?(manager?'Acordo judicial · conferir e gerar boletos':'Acordo judicial · aguardando boletos'):manager?'Aguardando aceite do responsável':agreementStatus.sent;
// Acordo ativo não é editável: só pode ser excluído, e só com todos os boletos cancelados (canDeleteAgreement).
const canEditAgreement=(agreement:Agreement)=>['draft','sent','accepted'].includes(agreement.status)&&!agreement.cancellation_reason;
const hasIssuedInstallment=(agreement:Agreement)=>(agreement.installments||[]).some(item=>Boolean(item.invoiceId));
// Acordo ativo também emite quando sobrou parcela sem boleto — ex.: a parcela
// adiantada que voltou para "Aguardando emissão" numa correção de pagamento.
const hasPendingInstallment=(agreement:Agreement)=>(agreement.installments||[]).some(item=>!item.invoiceId&&!item.canceledAt);
const canIssueAgreement=(agreement:Agreement)=>agreement.status==='accepted'||(agreement.status==='sent'&&agreement.judicial===true)||(agreement.status==='active'&&hasPendingInstallment(agreement));
const installmentStatus=(status:string|null,invoiceId:string|null,canceledAt?:string|null)=>canceledAt?'Cancelada':!invoiceId?'Aguardando emissão':status==='paid'?'Pago':status==='overdue'?'Vencido':status==='canceled'?'Cancelado':'Em aberto';
const canCancelInstallment=(item:{invoiceId:string|null;status:string|null;canceledAt?:string|null})=>!item.canceledAt&&(!item.invoiceId||['paid','canceled'].includes(item.status||''));
// Correção de pagamento em parcela errada: precisa de uma parcela com boleto
// pago e outra ainda não paga (POST /agreements/:id/payment-corrections).
const correctablePaid=(agreement:Agreement)=>(agreement.installments||[]).filter(item=>!item.canceledAt&&item.invoiceId&&item.status==='paid').sort((a,b)=>a.number-b.number);
const correctableDue=(agreement:Agreement)=>(agreement.installments||[]).filter(item=>!item.canceledAt&&item.status!=='paid').sort((a,b)=>a.number-b.number);
const canCorrectPayment=(agreement:Agreement)=>['accepted','active','at_risk'].includes(agreement.status)&&correctablePaid(agreement).length>0&&correctableDue(agreement).length>0;
const canDeleteAgreement=(agreement:Agreement)=>!['canceled','settled','rejected','expired'].includes(agreement.status)&&!agreement.cancellation_reason&&(agreement.installments||[]).every(item=>Boolean(item.canceledAt)||!item.invoiceId||item.status==='canceled');
const adjustmentLabel=(adjustment:DebtAdjustment)=>{
  const date=formatBrazilianDate(adjustment.createdAt);
  const author=adjustment.createdBy?` · ${adjustment.createdBy}`:'';
  const kind=adjustment.type==='delete'?'Excluído':adjustment.type==='partial_payment'?`Pagamento parcial de ${money(adjustment.amountCents||0)}`:'Editado';
  return `${kind} em ${date}${author}: ${adjustment.reason}`;
};

export default function Debts({ navigation }: any) {
  const { isMobile: compact } = useBreakpoint();
  const { userToken, user, condominiumFeatures } = useContext(AuthContext);
  const manager = ['sindico', 'subsindico'].includes(user?.role || '');
  const agreementEnabled = condominiumFeatures?.historico_acordos === true;
  const {scrollRef,tourOpen,registerSection,scrollToSection,openTour,closeTour,isActive}=useSectionTour();
  const [data, setData] = useState<DebtData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [agreements,setAgreements]=useState<Agreement[]>([]);
  const [negotiating,setNegotiating]=useState<string|null>(null);
  const [installments,setInstallments]=useState('3');
  const [firstDueDate,setFirstDueDate]=useState(()=>{const date=new Date();date.setDate(date.getDate()+10);return date.toLocaleDateString('pt-BR')});
  const [justifyingAgreement,setJustifyingAgreement]=useState<string|null>(null);
  const [justification,setJustification]=useState('');
  const [shouldRecalculate,setShouldRecalculate]=useState(false);
  const [detailsPerson,setDetailsPerson]=useState<PersonGroup|null>(null);
  const [detailsInstallmentsAgreement,setDetailsInstallmentsAgreement]=useState<Agreement|null>(null);
  const [reviewingAgreement,setReviewingAgreement]=useState<Agreement|null>(null);
  const [editingAgreement,setEditingAgreement]=useState<Agreement|null>(null);
  const [agreementOriginal,setAgreementOriginal]=useState('');
  const [agreementPaidBefore,setAgreementPaidBefore]=useState('');
  const [agreementDiscount,setAgreementDiscount]=useState('');
  const [agreementInstallments,setAgreementInstallments]=useState('');
  const [agreementFirstDueDate,setAgreementFirstDueDate]=useState('');
  const [agreementEditReason,setAgreementEditReason]=useState('');
  const [agreementEditError,setAgreementEditError]=useState('');
  const [notice,setNotice]=useState('');
  const [unitSearch,setUnitSearch]=useState('');
  const [onlyOpen,setOnlyOpen]=useState(false);

  const [showLegacyForm,setShowLegacyForm]=useState(false);
  const [legacyMode,setLegacyMode]=useState<'manual'|'import'>('manual');
  const [people,setPeople]=useState<Person[]>([]);
  const [legacyPersonSearch,setLegacyPersonSearch]=useState('');
  const [legacySelectedPersonId,setLegacySelectedPersonId]=useState('');
  const [legacyAmount,setLegacyAmount]=useState('');
  const [legacyDueDate,setLegacyDueDate]=useState('');
  const [legacyNegotiationType,setLegacyNegotiationType]=useState<'none'|'private'|'judicial'>('none');
  const [legacyProcessNumber,setLegacyProcessNumber]=useState('');
  const [legacyNotes,setLegacyNotes]=useState('');
  const [legacyAlreadyNegotiated,setLegacyAlreadyNegotiated]=useState(false);
  const [legacyNegotiatedTotal,setLegacyNegotiatedTotal]=useState('');
  const [legacyPaidBefore,setLegacyPaidBefore]=useState('');
  const [legacyInstallments,setLegacyInstallments]=useState('1');
  const [legacyFirstDueDate,setLegacyFirstDueDate]=useState('');
  const [legacySubmitting,setLegacySubmitting]=useState(false);
  const [legacyImportFile,setLegacyImportFile]=useState<File|{uri:string;name:string;mimeType?:string}|null>(null);
  const [legacyImporting,setLegacyImporting]=useState(false);
  const [legacyImportResult,setLegacyImportResult]=useState<{total:number;created:number;paid:number;duplicates:number;invalid:number;issues:Array<{row:number;message:string}>}|null>(null);

  const [editingDebt,setEditingDebt]=useState<DebtRow|null>(null);
  const [editAmount,setEditAmount]=useState('');
  const [editDueDate,setEditDueDate]=useState('');
  const [editNotes,setEditNotes]=useState('');
  const [editMarkPaid,setEditMarkPaid]=useState(false);
  const [editPaidAt,setEditPaidAt]=useState('');
  const [editReason,setEditReason]=useState('');
  const [editSubmitting,setEditSubmitting]=useState(false);

  const [payingDebt,setPayingDebt]=useState<DebtRow|null>(null);
  const [paymentAmount,setPaymentAmount]=useState('');
  const [paymentDate,setPaymentDate]=useState('');
  const [paymentReason,setPaymentReason]=useState('');
  const [paymentSubmitting,setPaymentSubmitting]=useState(false);

  const [deletingDebt,setDeletingDebt]=useState<DebtRow|null>(null);
  const [deleteReason,setDeleteReason]=useState('');
  const [deleteSubmitting,setDeleteSubmitting]=useState(false);

  const [cancelingInstallment,setCancelingInstallment]=useState<{agreementId:string;installmentId:string;number:number}|null>(null);
  const [installmentCancelReason,setInstallmentCancelReason]=useState('');
  const [installmentCancelSubmitting,setInstallmentCancelSubmitting]=useState(false);

  const [correctingAgreement,setCorrectingAgreement]=useState<Agreement|null>(null);
  const [correctionFrom,setCorrectionFrom]=useState('');
  const [correctionTo,setCorrectionTo]=useState('');
  const [correctionReason,setCorrectionReason]=useState('');
  const [correctionFile,setCorrectionFile]=useState<ReceiptFile|null>(null);
  const [correctionSubmitting,setCorrectionSubmitting]=useState(false);
  const [correctionError,setCorrectionError]=useState('');

  // bankSyncPending: a API mostrou o que já tinha enquanto ainda confere as
  // parcelas no Inter; a tela recarrega sozinha (sem o "Atualizando...") até a
  // conferência acabar, para nenhuma baixa ficar para a próxima abertura.
  const bankSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchAll = useCallback(async () => {
    const [debts, agreementData, peopleData] = await Promise.all([
      apiRequest<DebtData>(`/debts?asOf=${todayIso()}`, userToken!),
      agreementEnabled ? apiRequest<{ agreements: Agreement[]; bankSyncPending?: boolean }>('/agreements', userToken!) : Promise.resolve({agreements:[] as Agreement[], bankSyncPending:false}),
      manager ? apiRequest<{ users: Person[] }>('/users', userToken!) : Promise.resolve({users:[] as Person[]}),
    ]);
    setData(debts);
    setAgreements(agreementData.agreements);
    setPeople(peopleData.users);
    return Boolean(agreementData.bankSyncPending);
  }, [userToken, manager, agreementEnabled]);
  const scheduleBankSyncRefresh = useCallback((attempt: number) => {
    if (bankSyncTimer.current) clearTimeout(bankSyncTimer.current);
    if (attempt > 5) return;
    bankSyncTimer.current = setTimeout(() => {
      fetchAll().then(pending => { if (pending) scheduleBankSyncRefresh(attempt + 1); }).catch(() => {});
    }, 3000);
  }, [fetchAll]);

  const load = useCallback(async () => {
    if (!userToken) return;
    setLoading(true);
    setError('');
    try {
      if (await fetchAll()) scheduleBankSyncRefresh(1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível atualizar os débitos.');
    } finally {
      setLoading(false);
    }
  }, [userToken, fetchAll, scheduleBankSyncRefresh]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 5 * 60 * 1000);
    return () => { clearInterval(timer); if (bankSyncTimer.current) clearTimeout(bankSyncTimer.current); };
  }, [load]);

  const groupByUnit = (rows: DebtRow[], fallbackUnit: string | null | undefined): UnitGroup[] => {
    const unitGroups = new Map<string, Map<string, DebtRow[]>>();
    rows.forEach(row => {
      const unit = row.payerUnit?.trim() || fallbackUnit?.trim() || 'Sem apartamento';
      const people = unitGroups.get(unit) || new Map<string, DebtRow[]>();
      people.set(row.payerId, [...(people.get(row.payerId) || []), row]);
      unitGroups.set(unit, people);
    });
    return Array.from(unitGroups, ([unit, people]) => {
      const personGroups = Array.from(people, ([payerId, personRows]) => {
        const orderedRows = [...personRows].sort((a, b) => b.referenceMonth.localeCompare(a.referenceMonth) || b.dueDate.localeCompare(a.dueDate));
        const openRows = orderedRows.filter(row => row.open);
        return {
          payerId,
          payerName: personRows[0].payerName || personRows[0].payerId,
          payerRole: personRows[0].payerRole || '',
          rows: orderedRows,
          openCount: openRows.length,
          updatedTotalCents: openRows.reduce((sum, row) => sum + row.updatedTotalCents, 0),
        };
      }).sort((a, b) => {
        const rank = (role: string) => role === 'proprietario' ? 0 : role === 'inquilino' ? 1 : 2;
        return rank(a.payerRole) - rank(b.payerRole) || a.payerName.localeCompare(b.payerName, 'pt-BR');
      });
      return {
        unit,
        people: personGroups,
        openCount: personGroups.reduce((sum, p) => sum + p.openCount, 0),
        updatedTotalCents: personGroups.reduce((sum, p) => sum + p.updatedTotalCents, 0),
      };
    }).sort((a, b) => a.unit.localeCompare(b.unit, 'pt-BR', { numeric: true }));
  };

  const units = useMemo<UnitGroup[]>(() => {
    if (!data) return [];
    if (data.monitorOnly) {
      // Um card por apartamento, com todos os débitos da unidade (inclusive
      // boletos antigos no nome do próprio proprietário) sob o responsável
      // financeiro atual — é ele quem responde pela cobrança.
      return groupByUnit(data.rows, null).map(group => {
        const responsible = data.unitResponsibles?.find(item => item.unit === group.unit);
        const rows = group.people.flatMap(person => person.rows)
          .sort((a, b) => b.referenceMonth.localeCompare(a.referenceMonth) || b.dueDate.localeCompare(a.dueDate));
        const openRows = rows.filter(row => row.open);
        return {
          ...group,
          people: [{
            payerId: `unidade:${group.unit}`,
            payerName: responsible?.name || 'Responsável financeiro não definido',
            payerRole: 'responsavel_financeiro',
            rows,
            openCount: openRows.length,
            updatedTotalCents: openRows.reduce((sum, row) => sum + row.updatedTotalCents, 0),
          }],
        };
      });
    }
    return groupByUnit(data.rows.filter(row => !row.ownedElsewhere), data.person.unit);
  }, [data]);

  const ownedElsewhereUnits = useMemo<UnitGroup[]>(() => {
    if (!data) return [];
    return groupByUnit(data.rows.filter(row => row.ownedElsewhere), null);
  }, [data]);

  // Busca por apartamento OU nome do morador. Um apartamento entra na lista se
  // o próprio número casar (aí ele aparece inteiro) ou se algum morador casar —
  // nesse caso só os moradores que casaram são exibidos, senão pesquisar por
  // um nome traria de volta todos os outros responsáveis da mesma unidade.
  // Normaliza acento para "Veronica" achar "Verônica".
  const normalize = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('pt-BR').trim();
  const filterUnits = useCallback((groups: UnitGroup[]) => {
    const term = normalize(unitSearch);
    return groups.map(group => {
      const unitMatches = term.length === 0 || normalize(group.unit).includes(term);
      const people = group.people
        .filter(person => unitMatches || normalize(person.payerName).includes(term))
        .filter(person => !onlyOpen || person.openCount > 0);
      return { ...group, people, openCount: people.reduce((sum, p) => sum + p.openCount, 0), updatedTotalCents: people.reduce((sum, p) => sum + p.updatedTotalCents, 0) };
    }).filter(group => group.people.length > 0);
  }, [unitSearch, onlyOpen]);

  const visibleUnits = useMemo(() => filterUnits(units), [units, filterUnits]);
  const visibleOwnedElsewhereUnits = useMemo(() => filterUnits(ownedElsewhereUnits), [ownedElsewhereUnits, filterUnits]);
  const isFiltering = unitSearch.trim().length > 0 || onlyOpen;

  const filteredLegacyPeople = useMemo(() => {
    const term = legacyPersonSearch.trim().toLocaleLowerCase('pt-BR');
    if (term.length < 2) return [];
    return people.filter(person => (person.full_name || person.username).toLocaleLowerCase('pt-BR').includes(term)).slice(0, 8);
  }, [people, legacyPersonSearch]);
  const legacySelectedPerson = people.find(person => person.id === legacySelectedPersonId);

  const resetLegacyForm = () => {
    setShowLegacyForm(false);
    setLegacyMode('manual');
    setLegacyPersonSearch('');
    setLegacySelectedPersonId('');
    setLegacyAmount('');
    setLegacyDueDate('');
    setLegacyNegotiationType('none');
    setLegacyPaidBefore('');
    setLegacyProcessNumber('');
    setLegacyNotes('');
    setLegacyAlreadyNegotiated(false);
    setLegacyNegotiatedTotal('');
    setLegacyInstallments('1');
    setLegacyFirstDueDate('');
    setLegacyImportFile(null);
    setLegacyImportResult(null);
  };

  const selectLegacyImportFile = (event: any) => {
    setLegacyImportFile((event?.target?.files?.[0] as File) || null);
    setLegacyImportResult(null);
    setError('');
  };
  const selectLegacyImportFileNative = async () => {
    const result = await DocumentPicker.getDocumentAsync({ type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', copyToCacheDirectory: true });
    if (result.canceled) return;
    const asset = result.assets[0];
    setLegacyImportFile({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    setLegacyImportResult(null);
    setError('');
  };
  const importLegacyDebts = async () => {
    if (!userToken || !legacySelectedPersonId || !legacyImportFile) return;
    setLegacyImporting(true);
    setError('');
    setNotice('');
    try {
      const result = await apiUpload<{ message: string; total: number; created: number; paid: number; duplicates: number; invalid: number; issues: Array<{ row: number; message: string }> }>(
        `/invoices/legacy/import?userId=${legacySelectedPersonId}`,
        userToken,
        legacyImportFile,
      );
      setLegacyImportResult(result);
      setLegacyImportFile(null);
      setNotice(result.message);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Falha ao importar a planilha.');
    } finally {
      setLegacyImporting(false);
    }
  };

  const createLegacyDebt = async () => {
    if (!userToken || !legacySelectedPersonId) return;
    const dueDateIso = brazilianDateToIso(legacyDueDate);
    if (!dueDateIso) { setError('Informe a data de vencimento original no formato DD/MM/AAAA.'); return; }
    if (legacyNegotiationType === 'judicial' && !legacyProcessNumber.trim()) { setError('Informe o número do processo judicial.'); return; }
    const body: any = {
      userId: legacySelectedPersonId,
      amountCents: currencyToCents(legacyAmount),
      dueDate: dueDateIso,
      negotiationType: legacyNegotiationType === 'none' ? null : legacyNegotiationType,
      judicialProcessNumber: legacyNegotiationType === 'judicial' ? legacyProcessNumber.trim() : null,
      notes: legacyNotes.trim() || null,
      alreadyNegotiated: legacyAlreadyNegotiated,
    };
    if (legacyAlreadyNegotiated) {
      const firstDueDateIso = brazilianDateToIso(legacyFirstDueDate);
      if (!firstDueDateIso) { setError('Informe a data da primeira parcela do débito já negociado.'); return; }
      body.negotiatedTotalCents = currencyToCents(legacyNegotiatedTotal);
      body.paidBeforeCents = currencyToCents(legacyPaidBefore);
      body.installmentCount = Number(legacyInstallments);
      body.firstDueDate = firstDueDateIso;
    }
    setLegacySubmitting(true);
    setError('');
    setNotice('');
    try {
      const result = await apiRequest<{ message: string }>('/invoices/legacy', userToken, { method: 'POST', body: JSON.stringify(body) });
      setNotice(result.message);
      resetLegacyForm();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Falha ao cadastrar o débito antigo.');
    } finally {
      setLegacySubmitting(false);
    }
  };

  const communicate=async(unit:string,person:PersonGroup)=>{if(!userToken)return;const open=person.rows.filter(row=>row.open);if(!open.length)return;setLoading(true);setError('');setNotice('');try{const result=await apiRequest<{whatsappUrl:string|null;sentAutomatically:boolean}>('/agreements/communicate-debt',userToken,{method:'POST',body:JSON.stringify({userId:person.payerId,invoiceIds:open.map(row=>row.id)})});if(result.sentAutomatically){setNotice('Mensagem enviada automaticamente pelo WhatsApp oficial do condomínio.')}else if(result.whatsappUrl){await Linking.openURL(result.whatsappUrl)}await load()}catch(reason){setError(reason instanceof Error?reason.message:'Falha ao preparar a comunicação.')}finally{setLoading(false)}};
  const createAgreement=async(unit:string,person:PersonGroup)=>{if(!userToken)return;const dueDateIso=brazilianDateToIso(firstDueDate);if(!dueDateIso){setError('Informe o primeiro vencimento no formato DD/MM/AAAA.');return}const open=person.rows.filter(row=>row.open);if(!open.length)return;setLoading(true);try{await apiRequest('/agreements',userToken,{method:'POST',body:JSON.stringify({debtorUserId:person.payerId,invoiceIds:open.map(row=>row.id),installmentCount:Number(installments),firstDueDate:dueDateIso,notes:`Negociação dos débitos do apartamento ${unit} (${roleLabel(person.payerRole)})`})});setNegotiating(null);await load()}catch(reason){setError(reason instanceof Error?reason.message:'Falha ao criar a proposta.')}finally{setLoading(false)}};
  // Enviar, aceitar e emitir têm efeito financeiro (aceite congela débitos;
  // emitir gera boletos no banco): o botão só abre a confirmação.
  const [agreementAsk,setAgreementAsk]=useState<{agreement:Agreement;action:'send'|'accept'|'issue'}|null>(null);
  const agreementAskText:Record<'send'|'accept'|'issue',{title:string;message:string;label:string}>={
    send:{title:'Enviar esta proposta?',message:'O responsável pela unidade é avisado e poderá aceitar pelo app.',label:'Enviar proposta'},
    accept:{title:'Aceitar este acordo?',message:'Você confirma que leu as condições. Os débitos incluídos ficam congelados e as parcelas passam a valer.',label:'Aceitar acordo'},
    issue:{title:'Emitir as parcelas?',message:'Os boletos das parcelas serão gerados no banco agora.',label:'Emitir parcelas'},
  };
  const agreementAction=async(agreement:Agreement,action:'send'|'accept'|'issue')=>{if(!userToken)return;setLoading(true);try{const response=await apiRequest<{message?:string}>(`/agreements/${agreement.id}/${action}`,userToken,{method:'POST'});if(action==='issue'&&response?.message){setError('');setNotice(response.message)}await load()}catch(reason){setError(reason instanceof Error?reason.message:'Não foi possível atualizar o acordo.')}finally{setLoading(false)}};
  // Romper acordo nunca é automático: o síndico informa o motivo, confirma
  // num segundo diálogo e só então a API rompe (POST /agreements/:id/breach).
  const [breakingAgreement,setBreakingAgreement]=useState<Agreement|null>(null);
  const [breachReason,setBreachReason]=useState('');
  const [breachConfirm,setBreachConfirm]=useState(false);
  const closeBreach=()=>{setBreakingAgreement(null);setBreachConfirm(false);setBreachReason('')};
  const submitBreach=async()=>{if(!breakingAgreement||!userToken)return;const agreement=breakingAgreement;const reason=breachReason.trim();closeBreach();setLoading(true);try{const response=await apiRequest<{message?:string}>(`/agreements/${agreement.id}/breach`,userToken,{method:'POST',body:JSON.stringify({reason})});setError('');setNotice(response?.message||'Acordo rompido.');await load()}catch(reason){setError(reason instanceof Error?reason.message:'Não foi possível romper o acordo.')}finally{setLoading(false)}};
  const openEditAgreement=(agreement:Agreement)=>{setEditingAgreement(agreement);setAgreementOriginal(money(agreement.original_total_cents));setAgreementPaidBefore(money(Number(agreement.paid_before_cents||0)));setAgreementDiscount(money(Number(agreement.discount_cents||0)));setAgreementInstallments(String(agreement.installment_count));setAgreementFirstDueDate(formatBrazilianDate(agreement.first_due_date));setAgreementEditReason('');setAgreementEditError('')};
  const submitEditAgreement=async()=>{
    if(!editingAgreement||!userToken)return;
    const locked=hasIssuedInstallment(editingAgreement);
    const firstDueDateIso=brazilianDateToIso(agreementFirstDueDate);
    if(!locked&&!firstDueDateIso){setAgreementEditError('Informe o primeiro vencimento no formato DD/MM/AAAA.');return}
    setLoading(true);setAgreementEditError('');
    try{
      const body:any={originalTotalCents:editingAgreement.legacy_invoice_id?currencyToCents(agreementOriginal):editingAgreement.original_total_cents,paidBeforeCents:currencyToCents(agreementPaidBefore),discountCents:currencyToCents(agreementDiscount),reason:agreementEditReason.trim()};
      if(!locked){body.installmentCount=Number(agreementInstallments);body.firstDueDate=firstDueDateIso}
      const response=await apiRequest<{message?:string}>(`/agreements/${editingAgreement.id}/terms`,userToken,{method:'PUT',body:JSON.stringify(body)});
      setEditingAgreement(null);setError('');setNotice(response?.message||'Acordo atualizado.');await load();
    }catch(reason){setAgreementEditError(reason instanceof Error?reason.message:'Não foi possível editar o acordo.')}finally{setLoading(false)}
  };
  const issueReviewedAgreement=async()=>{if(!reviewingAgreement)return;const agreement=reviewingAgreement;setReviewingAgreement(null);await agreementAction(agreement,'issue')};
  
  const submitCancellation=async()=>{if(!justifyingAgreement||!userToken)return;setLoading(true);try{await apiRequest(`/agreements/${justifyingAgreement}/mark-all-canceled`,userToken,{method:'POST',body:JSON.stringify({cancellationReason:justification,recalculateValue:shouldRecalculate})});setJustifyingAgreement(null);setJustification('');setShouldRecalculate(false);await load()}catch(reason){setError(reason instanceof Error?reason.message:'Falha ao registrar cancelamento.')}finally{setLoading(false)}};

  const openEditDebt=(row:DebtRow)=>{setEditingDebt(row);setEditAmount(money(row.principalCents));setEditDueDate(formatBrazilianDate(row.dueDate));setEditNotes('');setEditMarkPaid(false);setEditPaidAt(formatBrazilianDate(todayIso()));setEditReason('')};
  const submitEditDebt=async()=>{
    if(!editingDebt||!userToken)return;
    const dueDateIso=brazilianDateToIso(editDueDate);
    if(!dueDateIso){setError('Informe o vencimento no formato DD/MM/AAAA.');return}
    if(!editReason.trim()){setError('Informe o motivo da edição.');return}
    if(editMarkPaid&&!brazilianDateToIso(editPaidAt)){setError('Informe a data em que o débito foi pago.');return}
    setEditSubmitting(true);setError('');setNotice('');
    try{
      const body:any={amountCents:currencyToCents(editAmount),dueDate:dueDateIso,notes:editNotes.trim()||null,reason:editReason.trim()};
      if(editMarkPaid){body.markPaid=true;body.paidAt=brazilianDateToIso(editPaidAt)}
      const result=await apiRequest<{message:string}>(`/debts/${editingDebt.id}`,userToken,{method:'PATCH',body:JSON.stringify(body)});
      setNotice(result.message);setEditingDebt(null);await load();
    }catch(reason){setError(reason instanceof Error?reason.message:'Falha ao editar o débito.')}finally{setEditSubmitting(false)}
  };

  const openPartialPayment=(row:DebtRow)=>{setPayingDebt(row);setPaymentAmount('');setPaymentDate(formatBrazilianDate(todayIso()));setPaymentReason('')};
  const submitPartialPayment=async()=>{
    if(!payingDebt||!userToken)return;
    const paidAtIso=brazilianDateToIso(paymentDate);
    if(!paidAtIso){setError('Informe a data do pagamento no formato DD/MM/AAAA.');return}
    if(!paymentReason.trim()){setError('Informe o motivo do pagamento parcial.');return}
    const amountCents=currencyToCents(paymentAmount);
    if(amountCents<=0){setError('Informe um valor de pagamento válido.');return}
    setPaymentSubmitting(true);setError('');setNotice('');
    try{
      const result=await apiRequest<{message:string}>(`/debts/${payingDebt.id}/partial-payment`,userToken,{method:'POST',body:JSON.stringify({amountCents,paidAt:paidAtIso,reason:paymentReason.trim()})});
      setNotice(result.message);setPayingDebt(null);await load();
    }catch(reason){setError(reason instanceof Error?reason.message:'Falha ao registrar o pagamento parcial.')}finally{setPaymentSubmitting(false)}
  };

  const openDeleteDebt=(row:DebtRow)=>{setDeletingDebt(row);setDeleteReason('')};
  const submitDeleteDebt=async()=>{
    if(!deletingDebt||!userToken)return;
    if(!deleteReason.trim()){setError('Informe o motivo da exclusão.');return}
    setDeleteSubmitting(true);setError('');setNotice('');
    try{
      const result=await apiRequest<{message:string}>(`/debts/${deletingDebt.id}`,userToken,{method:'DELETE',body:JSON.stringify({reason:deleteReason.trim()})});
      setNotice(result.message);setDeletingDebt(null);await load();
    }catch(reason){setError(reason instanceof Error?reason.message:'Falha ao excluir o débito.')}finally{setDeleteSubmitting(false)}
  };

  const openCancelInstallment=(agreementId:string,installmentId:string,number:number)=>{setCancelingInstallment({agreementId,installmentId,number});setInstallmentCancelReason('')};
  const submitCancelInstallment=async()=>{
    if(!cancelingInstallment||!userToken)return;
    if(!installmentCancelReason.trim()){setError('Informe o motivo do cancelamento da parcela.');return}
    setInstallmentCancelSubmitting(true);setError('');setNotice('');
    try{
      await apiRequest(`/agreements/${cancelingInstallment.agreementId}/installments/${cancelingInstallment.installmentId}`,userToken,{method:'DELETE',body:JSON.stringify({cancellationReason:installmentCancelReason.trim()})});
      setNotice('Parcela cancelada.');setCancelingInstallment(null);await load();
    }catch(reason){setError(reason instanceof Error?reason.message:'Falha ao cancelar a parcela.')}finally{setInstallmentCancelSubmitting(false)}
  };

  // Sugere o caso mais comum: pagou a última parcela paga (a mais adiantada)
  // no lugar da primeira ainda em aberto.
  const openPaymentCorrection=(agreement:Agreement)=>{
    const paidList=correctablePaid(agreement);const dueList=correctableDue(agreement);
    setCorrectingAgreement(agreement);setCorrectionFrom(paidList[paidList.length-1]?.id||'');setCorrectionTo(dueList[0]?.id||'');
    setCorrectionReason('');setCorrectionFile(null);setCorrectionError('');
  };
  const selectCorrectionFile=(event:any)=>{setCorrectionFile((event?.target?.files?.[0] as File)||null);setCorrectionError('')};
  const selectCorrectionFileNative=async()=>{
    const result=await DocumentPicker.getDocumentAsync({type:['application/pdf','image/jpeg','image/png','image/webp'],copyToCacheDirectory:true});
    if(result.canceled)return;
    const asset=result.assets[0];
    setCorrectionFile({uri:asset.uri,name:asset.name,mimeType:asset.mimeType||'application/pdf'});setCorrectionError('');
  };
  const submitPaymentCorrection=async()=>{
    if(!correctingAgreement||!userToken)return;
    if(!correctionFrom||!correctionTo){setCorrectionError('Escolha a parcela paga e a parcela devida.');return}
    if(!correctionReason.trim()){setCorrectionError('Informe o motivo da correção.');return}
    setCorrectionSubmitting(true);setCorrectionError('');
    try{
      const result=await apiFormUpload<{message:string}>(`/agreements/${correctingAgreement.id}/payment-corrections`,userToken,{fromInstallmentId:correctionFrom,toInstallmentId:correctionTo,reason:correctionReason.trim()},correctionFile||undefined);
      setCorrectingAgreement(null);setError('');setNotice(result.message);await load();
    }catch(reason){setCorrectionError(reason instanceof Error?reason.message:'Não foi possível corrigir o pagamento.')}finally{setCorrectionSubmitting(false)}
  };
  const openCorrectionReceipt=(agreement:Agreement,correction:PaymentCorrection)=>{
    if(!userToken||!correction.receiptFileName)return;
    openAuthenticatedFile(`/agreements/${agreement.id}/payment-corrections/${correction.id}/receipt`,userToken,correction.receiptFileName,correction.receiptMimeType||'application/pdf').catch(reason=>setError(reason instanceof Error?reason.message:'Falha ao abrir o comprovante.'));
  };

  const renderUnitGroup = (group: UnitGroup) => <View key={group.unit} style={styles.unitCard}>
    <View style={styles.unitHeader}>
      <View style={styles.unitIdentity}>
        <Text style={styles.unitLabel}>APARTAMENTO</Text>
        <Text style={styles.unitTitle}>{group.unit}</Text>
      </View>
      <View style={styles.unitTotalBox}>
        <Text style={styles.openBadge}>{group.openCount} em aberto</Text>
        <Text style={styles.unitTotalLabel}>Total atualizado</Text>
        <Text style={styles.unitTotal}>{money(group.updatedTotalCents)}</Text>
      </View>
    </View>

    {group.people.map(person => (
      <View key={person.payerId} style={styles.personCard}>
        <View style={styles.personHeader}>
          <View style={styles.grow}>
            <Text style={styles.personRole}>{roleLabel(person.payerRole).toUpperCase()}</Text>
            <Text style={styles.personName}>{person.payerName}</Text>
          </View>
          <View style={styles.personTotalBox}>
            <Text style={styles.personOpenBadge}>{person.openCount} em aberto</Text>
            <Text style={styles.personTotal}>{money(person.updatedTotalCents)}</Text>
          </View>
        </View>

        {manager&&agreementEnabled&&person.openCount>0?<View style={styles.unitActions}><Pressable onPress={()=>communicate(group.unit,person)} style={styles.secondaryAction}><Text style={styles.secondaryActionText}>Comunicar por WhatsApp</Text></Pressable><Pressable onPress={()=>setNegotiating(current=>current===person.payerId?null:person.payerId)} style={styles.primaryAction}><Text style={styles.primaryActionText}>Criar proposta de acordo</Text></Pressable></View>:null}
        {manager&&negotiating===person.payerId?<View style={styles.proposalForm}><Text style={styles.proposalTitle}>Nova proposta · {money(person.updatedTotalCents)}</Text><View style={styles.formRow}><View style={styles.field}><Text style={styles.fieldLabel}>Quantidade de parcelas</Text><TextInput value={installments} onChangeText={setInstallments} keyboardType="number-pad" style={styles.input}/></View><View style={styles.field}><Text style={styles.fieldLabel}>Primeiro vencimento</Text><TextInput value={firstDueDate} onChangeText={value=>setFirstDueDate(maskBrazilianDate(value))} placeholder="DD/MM/AAAA" keyboardType="number-pad" maxLength={10} style={styles.input}/></View><View style={styles.formButton}><AppButton title="Salvar proposta" onPress={()=>createAgreement(group.unit,person)} disabled={loading||!brazilianDateToIso(firstDueDate)}/></View></View><Text style={styles.formHint}>A dívida será congelada somente depois que o responsável aceitar a proposta.</Text></View>:null}

        <Pressable onPress={() => setDetailsPerson(person)} style={styles.debtTableTrigger}>
          <Text style={styles.debtTableTriggerText}>Ver tabela de débitos ({person.rows.length})</Text>
          <Text style={styles.debtChevron}>›</Text>
        </Pressable>
      </View>
    ))}
  </View>;

  const managerTourSteps:TourStep[]=[
    {key:'update',title:'Atualização automática dos valores',description:'Multa e mora são recalculadas automaticamente pela data de hoje toda vez que a tela carrega, e também sozinha a cada 5 minutos enquanto você fica na tela. Toque em "Atualizar agora" pra forçar um recálculo imediato — útil logo depois de registrar um pagamento ou editar um débito.'},
    {key:'legacy',title:'Cadastrar débito antigo',description:'Use pra lançar dívidas anteriores à existência do sistema, vinculadas a uma pessoa já cadastrada. Dá pra cadastrar manualmente um débito por vez ou importar uma planilha .xlsx com várias linhas (colunas MES, TAXA CONDOMINIO, VENCIMENTO BOLETO e SITUAÇÃO opcional pra marcar meses já pagos). Se marcar "já foi negociado", o valor fica congelado com parcelas fixas; se essa negociação for cancelada depois, o sistema volta a calcular multa e mora normalmente sobre o valor original.'},
    {key:'summary',title:'Resumo geral do condomínio',description:'Total de apartamentos com algum débito listado, quantidade de referências mensais em aberto no condomínio inteiro e a soma de tudo isso já com multa e mora recalculadas até hoje.'},
    {key:'agreements',title:'Propostas e acordos',description:'Acompanhe cada proposta de negociação pelo status: rascunho, aguardando aceite do morador, aceito (aguardando emissão dos boletos), ativo, sob risco, rompido ou quitado. Um acordo só passa a valer — e os débitos originais só ficam congelados — depois que o morador aceita as condições. Se todas as parcelas de um acordo ativo forem canceladas, dá pra registrar a justificativa do cancelamento total dele.'},
    {key:'units',title:'Débitos por apartamento',description:'Cada apartamento lista seus responsáveis (proprietário e/ou inquilino) com o total em aberto de cada um. "Comunicar por WhatsApp" notifica o morador sobre os débitos em aberto; "Criar proposta de acordo" parcela a dívida dele a partir de uma data de primeiro vencimento e uma quantidade de parcelas à sua escolha. Na tabela de débitos dá pra editar valor/vencimento, registrar um pagamento parcial recebido por fora do sistema, ou excluir um débito que já esteja pago ou cancelado.'},
  ];
  const residentTourSteps:TourStep[]=[
    {key:'update',title:'Atualização automática dos valores',description:'Multa e mora são recalculadas automaticamente pela data de hoje toda vez que a tela carrega, e também sozinha a cada 5 minutos. Toque em "Atualizar agora" se quiser forçar um recálculo na hora.'},
    {key:'summary',title:'Resumo geral',description:'Quantos apartamentos aparecem pra você (o seu e, se você for proprietário adicional de outra unidade, os que você acompanha), quantas referências mensais estão em aberto e o total já atualizado com multa e mora até hoje.'},
    {key:'agreements',title:'Meus acordos',description:'Acompanhe suas propostas de negociação de dívida. Quando o síndico envia uma, ela fica "Aguardando seu aceite" — leia as condições e toque em aceitar; só depois disso a dívida original é congelada e as parcelas passam a ser emitidas como boletos. Atraso numa parcela só gera um alerta; se a administração decidir romper o acordo, os débitos originais voltam a receber multa e mora normalmente.'},
    {key:'units',title:'Seus débitos em aberto',description:'Veja as referências mensais em aberto do seu apartamento, com valor original, multa, mora e total atualizado de cada uma. Toque em "Ver tabela de débitos" pra abrir o detalhamento completo, mês a mês.'},
    {key:'ownedElsewhere',title:'Apartamentos que você acompanha',description:'Se você é proprietário adicional de outra unidade além da que mora, os débitos dela aparecem aqui só pra consulta — quem responde pela cobrança é o morador daquele apartamento, então não há ações de edição ou negociação por aqui.'},
  ];
  const tourSteps=manager?managerTourSteps:residentTourSteps;

  return <><ScrollView ref={scrollRef} contentContainerStyle={[styles.container,compact&&styles.containerMobile]} refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}>
      <View style={styles.headerRow}><View style={styles.grow}><Text style={styles.eyebrow}>FINANCEIRO</Text>
      <Text style={styles.title}>Gestão de débitos por apartamento</Text>
      <Text style={styles.subtitle}>Cada apartamento apresenta suas referências mensais, encargos e total atualizado diariamente.</Text></View><TourButton onPress={openTour}/></View>

      <View ref={registerSection('update')} style={[styles.updateBox,isActive('update')&&styles.tourHighlight]}>
        <View style={styles.updateCopy}>
          <Text style={styles.updateTitle}>Atualização automática</Text>
          <Text style={styles.updateText}>{data ? `Multa de ${percent(data.rules.finePercent)}% e mora de ${percent(data.rules.dailyInterestPercent)}% ao dia, recalculadas pela data atual a cada atualização.` : 'Multa e mora recalculadas pela data atual a cada atualização.'}</Text>
          {data ? <Text style={styles.updateDate}>Posição em {formatBrazilianDate(data.asOf)}</Text> : null}
        </View>
        <View style={styles.updateAction}><AppButton title={loading ? 'Atualizando...' : 'Atualizar agora'} onPress={load} disabled={loading} /></View>
      </View>

      {manager ? <View ref={registerSection('legacy')} style={[styles.legacyTrigger,isActive('legacy')&&styles.tourHighlight]}><AppButton title="Cadastrar débito antigo" onPress={() => setShowLegacyForm(true)} variant="secondary" /></View> : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {data ? <>
        <View ref={registerSection('summary')} style={[styles.summaryRow,isActive('summary')&&styles.tourHighlight]}>
          <View style={styles.summary}><Text {...summaryValueProps} style={styles.summaryValue}>{units.length}</Text><Text {...summaryLabelProps} style={styles.summaryLabel}>apartamentos listados</Text></View>
          <View style={styles.summary}><Text {...summaryValueProps} style={styles.summaryValue}>{data.totals.openCount}</Text><Text {...summaryLabelProps} style={styles.summaryLabel}>referências em aberto</Text></View>
          <View style={styles.summaryTotal}><Text {...summaryValueProps} style={styles.summaryTotalValue}>{money(data.totals.updatedTotalCents)}</Text><Text {...summaryLabelProps} style={styles.summaryTotalLabel}>total atualizado do condomínio</Text></View>
        </View>

        {agreements.length?<View ref={registerSection('agreements')} style={[styles.agreements,isActive('agreements')&&styles.tourHighlight]}><Text style={styles.sectionTitle}>Propostas e acordos</Text><Text style={styles.sectionHint}>{manager?'Acompanhe propostas, aceites e emissão das parcelas.':'Consulte abaixo todos os valores, débitos incluídos, vencimentos e situação do seu acordo.'}</Text>{agreements.map(agreement=>{const discount=Number(agreement.discount_cents||0);const paidBefore=Number(agreement.paid_before_cents||0);const orderedItems=[...(agreement.items||[])].sort((a,b)=>b.referenceMonth.localeCompare(a.referenceMonth));const orderedInstallments=[...(agreement.installments||[])].sort((a,b)=>a.number-b.number);const paid=orderedInstallments.filter(item=>item.status==='paid').length;return <View key={agreement.id} style={[styles.agreementCard,agreement.status==='breached'&&styles.agreementCardDanger]}>
          <View style={styles.agreementHeader}><View style={styles.grow}><Text style={styles.agreementCode}>ACORDO {agreement.id.slice(0,8).toUpperCase()}</Text><Text style={styles.agreementTitle}>{agreement.apartment} · {agreement.debtor_name}</Text></View><Text style={[styles.agreementStatus,agreement.status==='breached'&&styles.agreementStatusDanger,agreement.status==='settled'&&styles.agreementStatusSuccess]}>{agreementStatusLabel(agreement,manager)}</Text></View>
          <View style={styles.agreementValues}><View style={[styles.agreementValueBox,compact&&styles.agreementValueBoxCompact]}><Text style={styles.valueLabel}>Dívida original</Text><Text {...summaryValueProps} style={styles.valueText}>{money(agreement.original_total_cents)}</Text></View>{paidBefore>0?<View style={[styles.agreementValueBox,compact&&styles.agreementValueBoxCompact]}><Text style={styles.valueLabel}>Valor pago até o momento</Text><Text {...summaryValueProps} style={styles.valueText}>{money(paidBefore)}</Text></View>:null}{discount>0?<View style={[styles.agreementValueBox,compact&&styles.agreementValueBoxCompact]}><Text style={styles.valueLabel}>Redução negociada</Text><Text {...summaryValueProps} style={styles.discountValue}>{money(discount)}</Text></View>:null}<View style={[styles.agreementValueBox,compact&&styles.agreementValueBoxCompact]}><Text style={styles.valueLabel}>Valor em aberto</Text><Text {...summaryValueProps} style={styles.valueStrong}>{money(agreement.negotiated_total_cents)}</Text></View><View style={[styles.agreementValueBox,compact&&styles.agreementValueBoxCompact]}><Text style={styles.valueLabel}>Condição</Text><Text {...summaryValueProps} style={styles.valueText}>{agreement.installment_count} parcela(s)</Text></View></View>
          <View style={styles.agreementInfo}><Text style={styles.infoText}>Primeiro vencimento: <Text style={styles.infoStrong}>{formatBrazilianDate(agreement.first_due_date)}</Text></Text>{agreement.valid_until?<Text style={styles.infoText}>Proposta válida até: <Text style={styles.infoStrong}>{formatBrazilianDate(agreement.valid_until)}</Text></Text>:null}{agreement.accepted_at?<Text style={styles.infoText}>Aceito em: <Text style={styles.infoStrong}>{formatBrazilianDate(agreement.accepted_at)}</Text></Text>:null}{agreement.judicial?<Text style={styles.infoText}>Acordo judicial: <Text style={styles.infoStrong}>{agreement.judicial_process_number?`processo ${agreement.judicial_process_number}`:'aceite dispensado'}</Text></Text>:null}{agreement.notes?<Text style={styles.infoText}>Observação: <Text style={styles.infoStrong}>{agreement.notes}</Text></Text>:null}</View>
          {orderedItems.length?<View style={styles.agreementSection}><Text style={styles.agreementSectionTitle}>Débitos incluídos no acordo</Text>{orderedItems.map(item=><View key={item.invoiceId} style={styles.detailRow}><View style={styles.grow}><Text style={styles.detailTitle}>Referência {formatBrazilianMonth(item.referenceMonth)}</Text><Text style={styles.detailMeta}>Vencimento original {formatBrazilianDate(item.dueDate)} · cálculo congelado em {formatBrazilianDate(item.frozenAt)}</Text></View><View style={styles.detailAmounts}><Text style={styles.detailMeta}>Taxa {money(item.principalCents)} + encargos {money(item.fineCents+item.interestCents)}</Text><Text style={styles.detailTotal}>{money(item.frozenTotalCents)}</Text></View></View>)}</View>:null}
          <Pressable onPress={()=>setDetailsInstallmentsAgreement(agreement)} style={styles.installmentTrigger}><View style={styles.installmentHeader}><Text style={styles.agreementSectionTitle}>Parcelas do acordo</Text><Text style={styles.progress}>{paid}/{agreement.installment_count} paga(s)</Text></View><Text style={styles.debtChevron}>Ver parcelas ›</Text></Pressable>
          {agreement.payment_corrections?.length?<View style={styles.agreementSection}><Text style={styles.agreementSectionTitle}>Correções de pagamento</Text>{agreement.payment_corrections.map(correction=><View key={correction.id} style={styles.detailRow}><View style={styles.grow}><Text style={styles.detailTitle}>Pagamento da parcela {correction.toNumber} feito no boleto da parcela {correction.fromNumber}</Text><Text style={styles.detailMeta}>Registrado em {formatBrazilianDate(correction.createdAt)}{correction.createdBy?` · ${correction.createdBy}`:''}</Text><Text style={styles.detailMeta}>Motivo: {correction.reason}</Text>{manager&&correction.replacedInvoiceStatus&&!['canceled','paid'].includes(correction.replacedInvoiceStatus)?<Text style={styles.correctionWarning}>Falta cancelar no Inter o boleto antigo da parcela {correction.toNumber}. Ele já não conta como dívida.</Text>:null}</View>{manager&&correction.receiptFileName?<Pressable onPress={()=>openCorrectionReceipt(agreement,correction)} style={styles.rowActionBtn}><Text style={styles.rowActionText}>Ver comprovante</Text></Pressable>:null}</View>)}</View>:null}
          {agreement.status==='breached'?<View style={styles.breachBox}><Text style={styles.breachTitle}>Acordo rompido</Text><Text style={styles.breachText}>{agreement.breach_reason||'As condições do acordo não foram cumpridas.'} Os débitos originais voltaram a receber atualização de multa e mora.</Text></View>:null}
          {agreement.overdue_alerts?.length?<View style={styles.riskBox}><Text style={styles.riskTitle}>Atenção: pagamento em atraso</Text>{agreement.overdue_alerts.map(alert=><Text key={`${alert.kind}-${alert.dueDate}`} style={styles.breachText}>{alert.kind==='taxa'?'Taxa condominial':'Parcela do acordo'} de {money(alert.amountCents)} vencida em {formatBrazilianDate(alert.dueDate)}.</Text>)}<Text style={styles.breachText}>{manager?'O acordo continua valendo. Pode ser só o banco ainda não ter confirmado o pagamento. Se o atraso persistir, você decide se rompe o acordo.':'O acordo continua valendo. Se você já pagou, aguarde a confirmação do banco; caso contrário, regularize para manter o acordo.'}</Text></View>:null}
          {manager&&['active','at_risk'].includes(agreement.status)&&!canDeleteAgreement(agreement)?<Text style={styles.infoText}>Acordo ativo não pode ser editado. Para excluí-lo, cancele antes todos os boletos das parcelas.</Text>:null}<View style={styles.agreementActions}>{manager&&agreement.status==='draft'?<View style={[styles.smallAction,compact&&styles.smallActionCompact]}><AppButton title="Enviar proposta" onPress={()=>setAgreementAsk({agreement,action:'send'})} disabled={loading}/></View>:null}{!manager&&agreement.status==='sent'&&!agreement.judicial?<View style={styles.acceptAction}><AppButton title="Li as condições e aceito o acordo" onPress={()=>setAgreementAsk({agreement,action:'accept'})} disabled={loading}/></View>:null}{manager&&canIssueAgreement(agreement)?<View style={[styles.smallAction,compact&&styles.smallActionCompact]}><AppButton title="Conferir valores e boletos" variant="attention" onPress={()=>setReviewingAgreement(agreement)} disabled={loading}/></View>:null}{manager&&canEditAgreement(agreement)?<View style={[styles.smallAction,compact&&styles.smallActionCompact]}><AppButton title="Editar acordo" onPress={()=>openEditAgreement(agreement)} disabled={loading}/></View>:null}{manager&&canDeleteAgreement(agreement)?<View style={[styles.smallAction,compact&&styles.smallActionCompact]}><AppButton title="Excluir acordo" onPress={()=>{setJustifyingAgreement(agreement.id);setJustification('');setShouldRecalculate(false)}} disabled={loading}/></View>:null}{manager&&canCorrectPayment(agreement)?<View style={[styles.smallAction,compact&&styles.smallActionCompact]}><AppButton title="Corrigir parcela paga por engano" variant="secondary" onPress={()=>openPaymentCorrection(agreement)} disabled={loading}/></View>:null}{manager&&['accepted','active','at_risk'].includes(agreement.status)?<View style={[styles.smallAction,compact&&styles.smallActionCompact]}><AppButton title="Romper acordo" variant="danger" onPress={()=>{setBreakingAgreement(agreement);setBreachReason('');setBreachConfirm(false)}} disabled={loading}/></View>:null}</View>
        </View>})}</View>:null}

        <View ref={registerSection('units')} style={[styles.unitsSection,isActive('units')&&styles.tourHighlight]}>
        {units.length ? <View style={styles.searchBox}>
          <View style={styles.searchField}>
            <Text style={styles.fieldLabel}>Buscar apartamento ou morador</Text>
            <TextInput value={unitSearch} onChangeText={setUnitSearch} placeholder="Ex.: 301, Bloco A - 12 ou Maria Cristina" style={styles.input}/>
          </View>
          <View style={styles.searchSide}>
            <Pressable onPress={()=>setOnlyOpen(current=>!current)} style={[styles.filterChip,onlyOpen&&styles.filterChipOn]}>
              <Text style={[styles.filterChipText,onlyOpen&&styles.filterChipTextOn]}>Somente com débito em aberto</Text>
            </Pressable>
            {isFiltering?<Pressable onPress={()=>{setUnitSearch('');setOnlyOpen(false)}} style={styles.clearFilter}><Text style={styles.clearFilterText}>Limpar filtros</Text></Pressable>:null}
          </View>
          {isFiltering?<Text style={styles.searchResult}>{visibleUnits.length} de {units.length} apartamento(s) · {money(visibleUnits.reduce((sum,group)=>sum+group.updatedTotalCents,0))} em aberto no resultado</Text>:null}
        </View> : null}

        <View style={styles.unitsList}>
        {!units.length
          ? <EmptyState title="Nenhum débito encontrado" description={manager ? 'Não há cobranças registradas para os apartamentos.' : data?.monitorOnly ? 'Não há cobranças registradas para os apartamentos que você acompanha.' : 'Não há cobranças registradas para o seu apartamento.'} />
          : visibleUnits.length
            ? visibleUnits.map(group => renderUnitGroup(group))
            : <EmptyState title="Nenhum resultado" description="Nenhum apartamento ou morador corresponde ao que você buscou. Ajuste os filtros acima." />}
        </View>
        </View>

        {!manager && ownedElsewhereUnits.length ? <View ref={registerSection('ownedElsewhere')} style={[styles.ownedElsewhereSection,isActive('ownedElsewhere')&&styles.tourHighlight]}>
          <Text style={styles.sectionTitle}>Apartamentos que você acompanha</Text>
          <Text style={styles.sectionHint}>Você é proprietário dessas unidades — só visualização, o morador/inquilino é quem responde pela cobrança.</Text>
          <View style={styles.unitsList}>{visibleOwnedElsewhereUnits.map(group => renderUnitGroup(group))}</View>
        </View> : null}
      </> : null}

      <Modal visible={!!detailsPerson} transparent animationType="fade" onRequestClose={() => setDetailsPerson(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.personTableModalContent}>
            {detailsPerson && <>
            <View style={styles.modalHeaderRow}>
              <Text style={[styles.modalTitle, styles.modalTitleFlex]}>{detailsPerson.payerRole === 'responsavel_financeiro' ? 'Novo responsável financeiro' : roleLabel(detailsPerson.payerRole)} · {detailsPerson.payerName}</Text>
              <Pressable onPress={() => setDetailsPerson(null)} style={styles.modalCloseButton} accessibilityLabel="Fechar" hitSlop={8}>
                <Text style={styles.modalCloseButtonText}>✕</Text>
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={{ gap: 14 }} style={styles.modalScrollBody}>
              <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={styles.tableScroll}>
                <View style={styles.table}>
                  <View style={[styles.tableRow, styles.tableHeader]}>
                    <Text style={[styles.headerCell, styles.referenceCell]}>Referência</Text>
                    {/* Visão do proprietário que só acompanha: a unidade mudou de pagador ao
                        longo do tempo, então cada mês mostra quem respondia por ele. */}
                    {detailsPerson.payerRole === 'responsavel_financeiro' ? <Text style={[styles.headerCell, styles.payerCell]}>Responsável financeiro do mês</Text> : null}
                    <Text style={[styles.headerCell, styles.alignRight]}>Taxa</Text>
                    <Text style={styles.headerCell}>Vencimento</Text>
                    <Text style={[styles.headerCell, styles.alignCenter]}>Dias de atraso</Text>
                    <Text style={[styles.headerCell, styles.alignRight]}>Multa{data ? ` ${percent(data.rules.finePercent)}%` : ''}</Text>
                    <Text style={[styles.headerCell, styles.alignRight]}>Mora{data ? ` ${percent(data.rules.dailyInterestPercent)}% a.d.` : ''}</Text>
                    <Text style={[styles.headerCell, styles.alignRight]}>Total atualizado</Text>
                    <Text style={styles.headerCell}>Situação</Text>
                    {manager ? <Text style={[styles.headerCell, styles.actionsCell]}>Ações</Text> : null}
                  </View>
                  {detailsPerson.rows.map(row => (
                    <View key={row.id} style={[styles.tableRow, row.status === 'paid' ? styles.paidRow : row.daysLate > 0 ? styles.lateRow : styles.openRow]}>
                      <View style={styles.referenceCellWrap}>
                        <Text style={[styles.cellText, styles.reference]}>{formatBrazilianMonth(row.referenceMonth)}</Text>
                        {row.invoiceType === 'legacy' ? (
                          <Text style={[styles.legacyTag, row.negotiationType === 'judicial' && styles.legacyTagJudicial]}>
                            {row.negotiationType === 'judicial' ? `JUDICIAL · Nº ${row.judicialProcessNumber}` : row.negotiationType === 'private' ? 'NEGOCIADO' : 'DÉBITO ANTIGO'}
                          </Text>
                        ) : row.invoiceType === 'reservation' ? <Text style={styles.legacyTag}>TAXA DE RESERVA</Text> : null}
                        {row.adjustments?.length ? (
                          <View style={styles.adjustmentsList}>
                            {row.adjustments.map(adjustment => <Text key={adjustment.id} style={styles.adjustmentText}>{adjustmentLabel(adjustment)}</Text>)}
                          </View>
                        ) : null}
                      </View>
                      {detailsPerson.payerRole === 'responsavel_financeiro' ? <Text style={[styles.cell, styles.payerCell]}>{row.payerName || '—'}</Text> : null}
                      <Text style={[styles.cell, styles.alignRight]}>{money(row.principalCents)}</Text>
                      <Text style={styles.cell}>{formatBrazilianDate(row.dueDate)}</Text>
                      <Text style={[styles.cell, styles.alignCenter]}>{row.daysLate}</Text>
                      <Text style={[styles.cell, styles.alignRight]}>{money(row.fineCents)}</Text>
                      <Text style={[styles.cell, styles.alignRight]}>{money(row.interestCents)}</Text>
                      <Text style={[styles.cell, styles.amount, styles.alignRight]}>{money(row.updatedTotalCents)}</Text>
                      <Text style={[styles.cell, styles.status, row.status === 'paid' ? styles.statusPaid : row.daysLate > 0 ? styles.statusLate : styles.statusOpen]}>
                        {row.frozenByAgreement ? 'Em acordo' : situation(row)}
                      </Text>
                      {manager ? (
                        <View style={[styles.cell, styles.actionsCell, styles.actionsCellRow]}>
                          <Pressable onPress={() => openEditDebt(row)} style={styles.rowActionBtn}><Text style={styles.rowActionText}>Editar</Text></Pressable>
                          {row.open ? <Pressable onPress={() => openPartialPayment(row)} style={styles.rowActionBtn}><Text style={styles.rowActionText}>Pag. parcial</Text></Pressable> : null}
                          {!row.inAgreement && ['paid', 'canceled'].includes(row.status) ? <Pressable onPress={() => openDeleteDebt(row)} style={styles.rowActionBtnDanger}><Text style={styles.rowActionTextDanger}>Excluir</Text></Pressable> : null}
                        </View>
                      ) : null}
                    </View>
                  ))}
                </View>
              </ScrollView>
              <AppButton title="Fechar" onPress={() => setDetailsPerson(null)} />
            </ScrollView>
            </>}
          </View>
        </View>
      </Modal>

      <Modal visible={!!detailsInstallmentsAgreement} transparent animationType="fade" onRequestClose={() => setDetailsInstallmentsAgreement(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.installmentsModalContent}>
            {detailsInstallmentsAgreement && <>
              <View style={styles.modalHeaderRow}>
                <Text style={[styles.modalTitle, styles.modalTitleFlex]}>Parcelas · ACORDO {detailsInstallmentsAgreement.id.slice(0,8).toUpperCase()}</Text>
                <Pressable onPress={() => setDetailsInstallmentsAgreement(null)} style={styles.modalCloseButton} accessibilityLabel="Fechar" hitSlop={8}>
                  <Text style={styles.modalCloseButtonText}>✕</Text>
                </Pressable>
              </View>
              <ScrollView contentContainerStyle={styles.installmentModalList} style={styles.modalScrollBody}>
                {[...(detailsInstallmentsAgreement.installments||[])].sort((a,b)=>a.number-b.number).map(item=>(
                  <View key={item.id} style={styles.detailRow}>
                    <View style={styles.grow}>
                      <Text style={styles.detailTitle}>Parcela {item.number} de {detailsInstallmentsAgreement.installment_count}</Text>
                      <Text style={styles.detailMeta}>Vencimento {formatBrazilianDate(item.dueDate)}</Text>
                      {item.cancellationReason ? <Text style={styles.detailMeta}>Motivo: {item.cancellationReason}</Text> : null}
                    </View>
                    <Text style={styles.installmentValue}>{money(item.amountCents)}</Text>
                    <Text style={[styles.installmentStatus,item.status==='paid'&&styles.installmentPaid,item.status==='overdue'&&styles.installmentOverdue,(item.status==='canceled'||item.canceledAt)&&styles.installmentCanceled]}>{installmentStatus(item.status,item.invoiceId,item.canceledAt)}</Text>
                    {manager&&canCancelInstallment(item)?<Pressable onPress={()=>openCancelInstallment(detailsInstallmentsAgreement.id,item.id,item.number)} style={styles.rowActionBtnDanger}><Text style={styles.rowActionTextDanger}>Cancelar</Text></Pressable>:null}
                  </View>
                ))}
              </ScrollView>
              <AppButton title="Fechar" onPress={() => setDetailsInstallmentsAgreement(null)} />
            </>}
          </View>
        </View>
      </Modal>

      <Modal visible={!!reviewingAgreement} transparent animationType="fade" onRequestClose={() => setReviewingAgreement(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.installmentsModalContent}>
            {reviewingAgreement && (() => {
              const pending=[...(reviewingAgreement.installments||[])].filter(item=>!item.invoiceId&&!item.canceledAt).sort((a,b)=>a.number-b.number);
              const pendingTotal=pending.reduce((sum,item)=>sum+item.amountCents,0);
              const mismatch=pending.length===(reviewingAgreement.installments||[]).length&&pendingTotal!==reviewingAgreement.negotiated_total_cents;
              return <>
                <View style={styles.modalHeaderRow}>
                  <Text style={[styles.modalTitle, styles.modalTitleFlex]}>Conferir · ACORDO {reviewingAgreement.id.slice(0,8).toUpperCase()}</Text>
                  <Pressable onPress={() => setReviewingAgreement(null)} style={styles.modalCloseButton} accessibilityLabel="Fechar" hitSlop={8}>
                    <Text style={styles.modalCloseButtonText}>✕</Text>
                  </Pressable>
                </View>
                <ScrollView contentContainerStyle={styles.installmentModalList} style={styles.modalScrollBody}>
                  <View style={styles.agreementInfo}>
                    <Text style={styles.infoText}>Responsável: <Text style={styles.infoStrong}>{reviewingAgreement.apartment} · {reviewingAgreement.debtor_name}</Text></Text>
                    <Text style={styles.infoText}>Dívida original: <Text style={styles.infoStrong}>{money(reviewingAgreement.original_total_cents)}</Text>{Number(reviewingAgreement.paid_before_cents||0)>0?<> · Valor pago até o momento: <Text style={styles.infoStrong}>{money(Number(reviewingAgreement.paid_before_cents))}</Text></>:null}{Number(reviewingAgreement.discount_cents||0)>0?<> · Redução negociada: <Text style={styles.infoStrong}>{money(Number(reviewingAgreement.discount_cents))}</Text></>:null} · Valor em aberto: <Text style={styles.infoStrong}>{money(reviewingAgreement.negotiated_total_cents)}</Text></Text>
                    {reviewingAgreement.judicial?<Text style={styles.infoText}>Acordo judicial{reviewingAgreement.judicial_process_number?` (processo ${reviewingAgreement.judicial_process_number})`:''}: <Text style={styles.infoStrong}>o aceite do responsável no aplicativo é dispensado.</Text></Text>:null}
                    <Text style={styles.infoText}>Boletos a gerar: <Text style={styles.infoStrong}>{pending.length} · total {money(pendingTotal)}</Text></Text>
                  </View>
                  {mismatch?<View style={styles.breachBox}><Text style={styles.breachTitle}>Soma diferente do valor em aberto</Text><Text style={styles.breachText}>As parcelas somam {money(pendingTotal)}, mas o valor em aberto é {money(reviewingAgreement.negotiated_total_cents)}. Confira antes de gerar.</Text></View>:null}
                  {pending.map(item=>(
                    <View key={item.id} style={styles.detailRow}>
                      <View style={styles.grow}>
                        <Text style={styles.detailTitle}>Parcela {item.number} de {reviewingAgreement.installment_count}</Text>
                        <Text style={styles.detailMeta}>Vencimento {formatBrazilianDate(item.dueDate)}</Text>
                      </View>
                      <Text style={styles.installmentValue}>{money(item.amountCents)}</Text>
                    </View>
                  ))}
                  {!pending.length?<Text style={styles.infoText}>Não há parcelas aguardando emissão neste acordo.</Text>:null}
                  <Text style={styles.infoText}>Ao gerar, todos os boletos acima são registrados no banco de uma vez e o responsável é avisado.</Text>
                </ScrollView>
                <View style={styles.modalActions}>
                  <Pressable onPress={() => setReviewingAgreement(null)} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Voltar</Text></Pressable>
                  <Pressable onPress={issueReviewedAgreement} disabled={loading||!pending.length} style={[styles.submitButton,styles.issueButton,(loading||!pending.length)&&styles.submitButtonDisabled]}><Text style={[styles.submitButtonText,styles.issueButtonText]}>{loading?'Gerando...':`Gerar ${pending.length} boleto(s)`}</Text></Pressable>
                </View>
              </>;
            })()}
          </View>
        </View>
      </Modal>

      <Modal visible={!!editingAgreement} transparent animationType="fade" onRequestClose={()=>setEditingAgreement(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.installmentsModalContent}>
            {editingAgreement && (() => {
              const locked=hasIssuedInstallment(editingAgreement);
              const originalCents=editingAgreement.legacy_invoice_id?currencyToCents(agreementOriginal):editingAgreement.original_total_cents;
              const openCents=originalCents-currencyToCents(agreementPaidBefore)-currencyToCents(agreementDiscount);
              const lockedMismatch=locked&&openCents!==editingAgreement.negotiated_total_cents;
              const count=Number(agreementInstallments);
              const invalid=openCents<=0||lockedMismatch||!agreementEditReason.trim()||(!locked&&(!Number.isInteger(count)||count<1||count>60||!brazilianDateToIso(agreementFirstDueDate)));
              const needsNewAcceptance=!locked&&editingAgreement.status==='accepted'&&!editingAgreement.judicial;
              return <>
                <Text style={styles.modalTitle}>Editar acordo · {editingAgreement.id.slice(0,8).toUpperCase()}</Text>
                <ScrollView style={styles.modalScrollBody} contentContainerStyle={styles.editModalBody} keyboardShouldPersistTaps="handled">
                {editingAgreement.legacy_invoice_id?<>
                  <Text style={styles.fieldLabel}>Dívida original</Text>
                  <TextInput value={agreementOriginal} onChangeText={value=>setAgreementOriginal(maskCurrency(value))} placeholder="R$ 0,00" keyboardType="number-pad" style={styles.input}/>
                </>:<Text style={styles.infoText}>Dívida original: <Text style={styles.infoStrong}>{money(editingAgreement.original_total_cents)}</Text> (soma dos débitos incluídos no acordo; não é editável)</Text>}
                <Text style={styles.fieldLabel}>Valor pago até o momento</Text>
                <TextInput value={agreementPaidBefore} onChangeText={value=>setAgreementPaidBefore(maskCurrency(value))} placeholder="R$ 0,00" keyboardType="number-pad" style={styles.input}/>
                <Text style={styles.fieldLabel}>Redução negociada</Text>
                <TextInput value={agreementDiscount} onChangeText={value=>setAgreementDiscount(maskCurrency(value))} placeholder="R$ 0,00" keyboardType="number-pad" style={styles.input}/>
                <Text style={styles.infoText}>Valor em aberto: <Text style={styles.infoStrong}>{money(Math.max(0,openCents))}</Text> (dívida original − valor pago − redução)</Text>
                {openCents<=0?<Text style={styles.legacyHint}>Valor pago e redução não podem zerar ou ultrapassar a dívida original.</Text>:null}
                {locked?<Text style={styles.legacyHint}>Este acordo já tem boleto emitido: o valor em aberto ({money(editingAgreement.negotiated_total_cents)}), as parcelas e os vencimentos não mudam. Você pode corrigir a dívida original, quanto foi pago e quanto foi redução, desde que o valor em aberto continue o mesmo.</Text>:<View style={styles.formRow}>
                  <View style={styles.field}>
                    <Text style={styles.fieldLabel}>Quantidade de parcelas</Text>
                    <TextInput value={agreementInstallments} onChangeText={setAgreementInstallments} keyboardType="number-pad" style={styles.input}/>
                  </View>
                  <View style={styles.field}>
                    <Text style={styles.fieldLabel}>Primeira parcela</Text>
                    <TextInput value={agreementFirstDueDate} onChangeText={value=>setAgreementFirstDueDate(maskBrazilianDate(value))} placeholder="DD/MM/AAAA" keyboardType="number-pad" maxLength={10} style={styles.input}/>
                  </View>
                </View>}
                {lockedMismatch&&openCents>0?<Text style={styles.legacyHint}>Com esses valores o valor em aberto ficaria {money(openCents)}; ele precisa continuar {money(editingAgreement.negotiated_total_cents)}.</Text>:null}
                {!locked?<Text style={styles.legacyHint}>Ao mudar o valor em aberto, a quantidade de parcelas ou o primeiro vencimento, as parcelas são refeitas em valores iguais.{needsNewAcceptance?' Como o responsável já aceitou, ele precisará aceitar de novo as novas condições.':''}</Text>:null}
                <Text style={styles.fieldLabel}>Motivo da edição</Text>
                <TextInput value={agreementEditReason} onChangeText={setAgreementEditReason} placeholder="Por que este acordo está sendo editado?" multiline numberOfLines={2} style={styles.justificationInput}/>
                </ScrollView>
                {agreementEditError?<Text style={styles.error}>{agreementEditError}</Text>:null}
                <View style={styles.modalActions}>
                  <Pressable onPress={()=>setEditingAgreement(null)} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Cancelar</Text></Pressable>
                  <Pressable onPress={submitEditAgreement} disabled={loading||invalid} style={[styles.submitButton,(loading||invalid)&&styles.submitButtonDisabled]}><Text style={styles.submitButtonText}>{loading?'Salvando...':'Salvar alterações'}</Text></Pressable>
                </View>
              </>;
            })()}
          </View>
        </View>
      </Modal>

      <Modal visible={!!justifyingAgreement} transparent animationType="fade" onRequestClose={()=>setJustifyingAgreement(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Excluir acordo</Text>
            <TextInput placeholder="Motivo da exclusão..." value={justification} onChangeText={setJustification} multiline numberOfLines={4} style={styles.justificationInput}/>
            <View style={styles.checkboxRow}>
              <Pressable onPress={()=>setShouldRecalculate(!shouldRecalculate)} style={styles.checkbox}>
                <Text style={shouldRecalculate?styles.checkboxChecked:styles.checkboxUnchecked}>{shouldRecalculate?'☑':'☐'}</Text>
              </Pressable>
              <Text style={styles.checkboxLabel}>{data ? `Recalcular valor total (${percent(data.rules.finePercent)}% multa + ${percent(data.rules.dailyInterestPercent)}% mora ao dia)` : 'Recalcular valor total (multa + mora ao dia)'}</Text>
            </View>
            <View style={styles.modalActions}>
              <Pressable onPress={()=>setJustifyingAgreement(null)} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Cancelar</Text></Pressable>
              <Pressable onPress={submitCancellation} disabled={loading||!justification.trim()} style={[styles.submitButton,(!justification.trim()||loading)&&styles.submitButtonDisabled]}><Text style={styles.submitButtonText}>{loading?'Salvando...':'Salvar justificativa'}</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={!!breakingAgreement&&!breachConfirm} transparent animationType="fade" onRequestClose={closeBreach}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Romper acordo {breakingAgreement?.id.slice(0,8).toUpperCase()}</Text>
            <Text style={styles.legacyHint}>Os débitos incluídos deixam de estar congelados e voltam a receber multa e mora. O responsável pela unidade será avisado. Boletos de parcelas ainda em aberto continuam no banco até você cancelá-los.</Text>
            <TextInput placeholder="Motivo do rompimento..." value={breachReason} onChangeText={setBreachReason} multiline numberOfLines={4} style={styles.justificationInput}/>
            <View style={styles.modalActions}>
              <Pressable onPress={closeBreach} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Cancelar</Text></Pressable>
              <Pressable onPress={()=>setBreachConfirm(true)} disabled={loading||!breachReason.trim()} style={[styles.submitButton,(!breachReason.trim()||loading)&&styles.submitButtonDisabled]}><Text style={styles.submitButtonText}>Continuar</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <AppDialog visible={!!breakingAgreement&&breachConfirm} title="Tem certeza que deseja romper o acordo?" message={breakingAgreement?`Acordo ${breakingAgreement.id.slice(0,8).toUpperCase()} · ${breakingAgreement.apartment} · ${breakingAgreement.debtor_name}. Motivo: ${breachReason.trim()}. Esta ação não pode ser desfeita.`:''} confirmLabel="Sim, romper acordo" cancelLabel="Voltar" onConfirm={()=>{void submitBreach()}} onClose={closeBreach}/>

      <Modal visible={!!editingDebt} transparent animationType="fade" onRequestClose={()=>setEditingDebt(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            {editingDebt && <>
            <Text style={styles.modalTitle}>Editar débito · {formatBrazilianMonth(editingDebt.referenceMonth)}</Text>
            {editingDebt.externalId ? <Text style={styles.legacyHint}>Este débito já foi emitido no banco: valor e vencimento não podem ser alterados aqui. Você ainda pode marcar como pago ou registrar uma observação.</Text> : null}
            <Text style={styles.fieldLabel}>Valor</Text>
            <TextInput value={editAmount} onChangeText={value=>setEditAmount(maskCurrency(value))} keyboardType="number-pad" editable={!editingDebt.externalId} style={[styles.input,editingDebt.externalId&&styles.inputDisabled]}/>
            <Text style={styles.fieldLabel}>Vencimento</Text>
            <TextInput value={editDueDate} onChangeText={value=>setEditDueDate(maskBrazilianDate(value))} placeholder="DD/MM/AAAA" keyboardType="number-pad" maxLength={10} editable={!editingDebt.externalId} style={[styles.input,editingDebt.externalId&&styles.inputDisabled]}/>
            <Text style={styles.fieldLabel}>Observação (opcional)</Text>
            <TextInput value={editNotes} onChangeText={setEditNotes} placeholder="Detalhes adicionais" multiline numberOfLines={3} style={styles.justificationInput}/>
            <Pressable onPress={()=>setEditMarkPaid(current=>!current)} style={styles.checkboxRow}>
              <View style={styles.checkbox}><Text style={editMarkPaid?styles.checkboxChecked:styles.checkboxUnchecked}>{editMarkPaid?'☑':'☐'}</Text></View>
              <Text style={styles.checkboxLabel}>Marcar como pago (ex.: débito antigo que já tinha sido pago antes de entrar no sistema).</Text>
            </Pressable>
            {editMarkPaid ? <>
              <Text style={styles.fieldLabel}>Data do pagamento</Text>
              <TextInput value={editPaidAt} onChangeText={value=>setEditPaidAt(maskBrazilianDate(value))} placeholder="DD/MM/AAAA" keyboardType="number-pad" maxLength={10} style={styles.input}/>
            </> : null}
            <Text style={styles.fieldLabel}>Motivo da edição</Text>
            <TextInput value={editReason} onChangeText={setEditReason} placeholder="Por que este débito está sendo editado?" multiline numberOfLines={2} style={styles.justificationInput}/>
            <View style={styles.modalActions}>
              <Pressable onPress={()=>setEditingDebt(null)} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Cancelar</Text></Pressable>
              <Pressable onPress={submitEditDebt} disabled={editSubmitting||!editReason.trim()} style={[styles.submitButton,(editSubmitting||!editReason.trim())&&styles.submitButtonDisabled]}><Text style={styles.submitButtonText}>{editSubmitting?'Salvando...':'Salvar edição'}</Text></Pressable>
            </View>
            </>}
          </View>
        </View>
      </Modal>

      <Modal visible={!!payingDebt} transparent animationType="fade" onRequestClose={()=>setPayingDebt(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            {payingDebt && <>
            <Text style={styles.modalTitle}>Registrar pagamento parcial</Text>
            <Text style={styles.legacyHint}>Saldo em aberto atual: {money(payingDebt.principalCents)}. Informe quanto já foi pago (por fora do sistema); o restante continua em aberto.</Text>
            <Text style={styles.fieldLabel}>Valor pago</Text>
            <TextInput value={paymentAmount} onChangeText={value=>setPaymentAmount(maskCurrency(value))} placeholder="R$ 0,00" keyboardType="number-pad" style={styles.input}/>
            <Text style={styles.fieldLabel}>Data do pagamento</Text>
            <TextInput value={paymentDate} onChangeText={value=>setPaymentDate(maskBrazilianDate(value))} placeholder="DD/MM/AAAA" keyboardType="number-pad" maxLength={10} style={styles.input}/>
            <Text style={styles.fieldLabel}>Motivo</Text>
            <TextInput value={paymentReason} onChangeText={setPaymentReason} placeholder="Ex.: pago em dinheiro antes do cadastro" multiline numberOfLines={2} style={styles.justificationInput}/>
            <View style={styles.modalActions}>
              <Pressable onPress={()=>setPayingDebt(null)} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Cancelar</Text></Pressable>
              <Pressable onPress={submitPartialPayment} disabled={paymentSubmitting||!paymentReason.trim()||currencyToCents(paymentAmount)<=0} style={[styles.submitButton,(paymentSubmitting||!paymentReason.trim()||currencyToCents(paymentAmount)<=0)&&styles.submitButtonDisabled]}><Text style={styles.submitButtonText}>{paymentSubmitting?'Salvando...':'Registrar pagamento'}</Text></Pressable>
            </View>
            </>}
          </View>
        </View>
      </Modal>

      <Modal visible={!!deletingDebt} transparent animationType="fade" onRequestClose={()=>setDeletingDebt(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            {deletingDebt && <>
            <Text style={styles.modalTitle}>Excluir débito</Text>
            <Text style={styles.legacyHint}>{formatBrazilianMonth(deletingDebt.referenceMonth)} · {money(deletingDebt.principalCents)}. Esta ação remove o débito das listagens, mas mantém o histórico para auditoria.</Text>
            <Text style={styles.fieldLabel}>Motivo da exclusão</Text>
            <TextInput value={deleteReason} onChangeText={setDeleteReason} placeholder="Ex.: lançamento duplicado" multiline numberOfLines={3} style={styles.justificationInput}/>
            <View style={styles.modalActions}>
              <Pressable onPress={()=>setDeletingDebt(null)} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Cancelar</Text></Pressable>
              <Pressable onPress={submitDeleteDebt} disabled={deleteSubmitting||!deleteReason.trim()} style={[styles.submitButton,(deleteSubmitting||!deleteReason.trim())&&styles.submitButtonDisabled]}><Text style={styles.submitButtonText}>{deleteSubmitting?'Excluindo...':'Excluir débito'}</Text></Pressable>
            </View>
            </>}
          </View>
        </View>
      </Modal>

      <Modal visible={!!cancelingInstallment} transparent animationType="fade" onRequestClose={()=>setCancelingInstallment(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            {cancelingInstallment && <>
            <Text style={styles.modalTitle}>Cancelar parcela {cancelingInstallment.number}</Text>
            <Text style={styles.fieldLabel}>Motivo</Text>
            <TextInput value={installmentCancelReason} onChangeText={setInstallmentCancelReason} placeholder="Motivo do cancelamento" multiline numberOfLines={3} style={styles.justificationInput}/>
            <View style={styles.modalActions}>
              <Pressable onPress={()=>setCancelingInstallment(null)} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Voltar</Text></Pressable>
              <Pressable onPress={submitCancelInstallment} disabled={installmentCancelSubmitting||!installmentCancelReason.trim()} style={[styles.submitButton,(installmentCancelSubmitting||!installmentCancelReason.trim())&&styles.submitButtonDisabled]}><Text style={styles.submitButtonText}>{installmentCancelSubmitting?'Cancelando...':'Cancelar parcela'}</Text></Pressable>
            </View>
            </>}
          </View>
        </View>
      </Modal>

      <Modal visible={!!correctingAgreement} transparent animationType="fade" onRequestClose={()=>setCorrectingAgreement(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.installmentsModalContent}>
            {correctingAgreement && (() => {
              const paidList=correctablePaid(correctingAgreement);
              const dueList=correctableDue(correctingAgreement);
              const from=paidList.find(item=>item.id===correctionFrom);
              const to=dueList.find(item=>item.id===correctionTo);
              const invalid=!from||!to||!correctionReason.trim();
              const chip=(item:Agreement['installments'][number],selected:boolean,onPress:()=>void)=><Pressable key={item.id} onPress={onPress} style={[styles.filterChip,selected&&styles.filterChipOn]}><Text style={[styles.filterChipText,selected&&styles.filterChipTextOn]}>Parcela {item.number} · {formatBrazilianDate(item.dueDate)} · {money(item.amountCents)} · {installmentStatus(item.status,item.invoiceId,item.canceledAt)}</Text></Pressable>;
              return <>
                <View style={styles.modalHeaderRow}>
                  <Text style={[styles.modalTitle, styles.modalTitleFlex]}>Corrigir parcela paga por engano · {correctingAgreement.id.slice(0,8).toUpperCase()}</Text>
                  <Pressable onPress={()=>setCorrectingAgreement(null)} style={styles.modalCloseButton} accessibilityLabel="Fechar" hitSlop={8}><Text style={styles.modalCloseButtonText}>✕</Text></Pressable>
                </View>
                <ScrollView style={styles.modalScrollBody} contentContainerStyle={styles.editModalBody} keyboardShouldPersistTaps="handled">
                  <Text style={styles.legacyHint}>Use quando o responsável pagou o boleto de uma parcela futura no lugar da parcela que vencia. O pagamento passa para a parcela devida, sem multa. A parcela adiantada volta a ficar em aberto, com o mesmo vencimento, e o acordo continua terminando na mesma data.</Text>
                  <Text style={styles.fieldLabel}>Boleto que foi pago (parcela adiantada)</Text>
                  <View style={styles.chipWrap}>{paidList.map(item=>chip(item,item.id===correctionFrom,()=>setCorrectionFrom(item.id)))}</View>
                  <Text style={styles.fieldLabel}>Parcela que ele queria pagar (devida)</Text>
                  <View style={styles.chipWrap}>{dueList.map(item=>chip(item,item.id===correctionTo,()=>setCorrectionTo(item.id)))}</View>
                  {from&&to?<View style={styles.agreementInfo}>
                    <Text style={styles.infoText}>Parcela {to.number} ({formatBrazilianDate(to.dueDate)}): <Text style={styles.infoStrong}>passa a constar como paga</Text></Text>
                    <Text style={styles.infoText}>Parcela {from.number} ({formatBrazilianDate(from.dueDate)}): <Text style={styles.infoStrong}>volta para "Aguardando emissão"</Text>. Depois gere o novo boleto em "Conferir valores e boletos".</Text>
                    {to.invoiceId&&to.status!=='canceled'?<Text style={styles.infoText}>O boleto atual da parcela {to.number} <Text style={styles.infoStrong}>sai da dívida, mas continua no banco</Text>: cancele-o no Inter para ele não ser pago de novo.</Text>:null}
                    {from.amountCents!==to.amountCents?<Text style={styles.infoText}>As parcelas têm valores diferentes ({money(from.amountCents)} e {money(to.amountCents)}). Os valores também são trocados, para o total do acordo não mudar.</Text>:null}
                    <Text style={styles.infoText}>O responsável recebe um aviso explicando a correção.</Text>
                  </View>:null}
                  <Text style={styles.fieldLabel}>Motivo</Text>
                  <TextInput value={correctionReason} onChangeText={setCorrectionReason} placeholder="Ex.: pagou em 10/11/2026 o boleto da parcela de 11/2028 em vez do de 11/2026" multiline numberOfLines={3} style={styles.justificationInput}/>
                  <Text style={styles.fieldLabel}>Comprovante de pagamento (PDF ou imagem, até 10 MB)</Text>
                  {Platform.OS==='web'
                    ?React.createElement('input' as any,{type:'file',accept:'application/pdf,image/jpeg,image/png,image/webp',onChange:selectCorrectionFile,disabled:correctionSubmitting,style:{display:'block',marginTop:6,marginBottom:6,width:'100%'}})
                    :<Pressable onPress={selectCorrectionFileNative} disabled={correctionSubmitting} style={styles.legacyImportPicker}><Text style={styles.legacyImportPickerText}>{correctionFile?correctionFile.name:'Selecionar comprovante'}</Text></Pressable>}
                  <Text style={styles.legacyHint}>O comprovante é guardado no Google Drive do condomínio, na pasta do mês, e fica disponível neste acordo.</Text>
                </ScrollView>
                {correctionError?<Text style={styles.error}>{correctionError}</Text>:null}
                <View style={styles.modalActions}>
                  <Pressable onPress={()=>setCorrectingAgreement(null)} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Cancelar</Text></Pressable>
                  <Pressable onPress={submitPaymentCorrection} disabled={correctionSubmitting||invalid} style={[styles.submitButton,(correctionSubmitting||invalid)&&styles.submitButtonDisabled]}><Text style={styles.submitButtonText}>{correctionSubmitting?'Salvando...':'Corrigir pagamento'}</Text></Pressable>
                </View>
              </>;
            })()}
          </View>
        </View>
      </Modal>

      <Modal visible={showLegacyForm} transparent animationType="fade" onRequestClose={resetLegacyForm}>
        <View style={styles.modalOverlay}>
          <View style={styles.legacyModalContent}>
            <ScrollView contentContainerStyle={{ gap: 12 }}>
              <Text style={styles.modalTitle}>Cadastrar débito antigo</Text>
              <Text style={styles.legacyHint}>Débito anterior à existência do sistema, para um apartamento e proprietário/inquilino já cadastrado.</Text>

              <Text style={styles.fieldLabel}>Pessoa responsável</Text>
              {legacySelectedPerson ? (
                <View style={styles.legacyPersonSelected}>
                  <Text style={styles.legacyPersonName}>✓ {legacySelectedPerson.full_name || legacySelectedPerson.username}</Text>
                  <Text style={styles.legacyPersonMeta}>{legacySelectedPerson.unit || 'Sem unidade'}</Text>
                  <Pressable onPress={() => { setLegacySelectedPersonId(''); setLegacyPersonSearch(''); }}><Text style={styles.legacyChangePerson}>Trocar</Text></Pressable>
                </View>
              ) : (
                <>
                  <TextInput value={legacyPersonSearch} onChangeText={setLegacyPersonSearch} placeholder="Digite ao menos 2 letras do nome" autoCapitalize="words" style={styles.input} />
                  {legacyPersonSearch.trim().length >= 2 ? (
                    <View style={styles.legacyPeopleList}>
                      {filteredLegacyPeople.length ? filteredLegacyPeople.map(person => (
                        <Pressable key={person.id} onPress={() => { setLegacySelectedPersonId(person.id); setLegacyPersonSearch(person.full_name || person.username); }} style={styles.legacyPersonOption}>
                          <Text style={styles.legacyPersonName}>{person.full_name || person.username}</Text>
                          <Text style={styles.legacyPersonMeta}>{person.unit || 'Sem unidade'}</Text>
                        </Pressable>
                      )) : <Text style={styles.legacyHint}>Nenhuma pessoa encontrada.</Text>}
                    </View>
                  ) : null}
                </>
              )}

              {legacySelectedPerson ? (
                <>
                  <View style={styles.legacyChips}>
                    <Pressable onPress={() => setLegacyMode('manual')} style={[styles.legacyChip, legacyMode === 'manual' && styles.legacyChipOn]}><Text style={[styles.legacyChipText, legacyMode === 'manual' && styles.legacyChipTextOn]}>Cadastro manual</Text></Pressable>
                    <Pressable onPress={() => setLegacyMode('import')} style={[styles.legacyChip, legacyMode === 'import' && styles.legacyChipOn]}><Text style={[styles.legacyChipText, legacyMode === 'import' && styles.legacyChipTextOn]}>Importar planilha</Text></Pressable>
                  </View>

                  {legacyMode === 'import' ? (
                    <View style={styles.legacyImportBox}>
                      <Text style={styles.legacyImportTitle}>Importar planilha (.xlsx)</Text>
                      <Text style={styles.legacyHint}>Colunas esperadas: MES, TAXA CONDOMINIO, VENCIMENTO BOLETO e SITUAÇÃO (opcional, para identificar meses já pagos). Multa{data ? ` ${percent(data.rules.finePercent)}%` : ''}, mora{data ? ` ${percent(data.rules.dailyInterestPercent)}% a.d.` : ''} e total são sempre recalculados pelo sistema — os valores dessas colunas na planilha são ignorados.</Text>
                      {Platform.OS === 'web' ? (
                        <View>
                          {React.createElement('input' as any, { type: 'file', accept: '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', onChange: selectLegacyImportFile, disabled: legacyImporting, style: { display: 'block', marginTop: 10, marginBottom: 10, width: '100%' } })}
                          {legacyImportFile ? <Text style={styles.legacyPersonMeta}>Selecionado: {legacyImportFile.name}</Text> : <Text style={styles.legacyPersonMeta}>Nenhum arquivo selecionado.</Text>}
                        </View>
                      ) : (
                        <View>
                          <Pressable onPress={selectLegacyImportFileNative} disabled={legacyImporting} style={styles.legacyImportPicker}>
                            <Text style={styles.legacyImportPickerText}>Selecionar planilha no aparelho</Text>
                          </Pressable>
                          {legacyImportFile ? <Text style={styles.legacyPersonMeta}>Selecionado: {legacyImportFile.name}</Text> : <Text style={styles.legacyPersonMeta}>Nenhum arquivo selecionado.</Text>}
                        </View>
                      )}
                      <View style={styles.modalActions}>
                        <Pressable onPress={resetLegacyForm} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Cancelar</Text></Pressable>
                        <Pressable onPress={importLegacyDebts} disabled={legacyImporting || !legacyImportFile} style={[styles.submitButton, (legacyImporting || !legacyImportFile) && styles.submitButtonDisabled]}>
                          <Text style={styles.submitButtonText}>{legacyImporting ? 'Importando...' : 'Importar planilha'}</Text>
                        </Pressable>
                      </View>
                      {legacyImportResult ? (
                        <View style={styles.legacyImportResult}>
                          <Text style={styles.legacyPersonName}>{legacyImportResult.total} linha(s) processada(s)</Text>
                          <Text style={styles.legacyPersonMeta}>{legacyImportResult.created} importado(s) · {legacyImportResult.paid} já pago(s) · {legacyImportResult.duplicates} duplicado(s) · {legacyImportResult.invalid} inválido(s)</Text>
                          {legacyImportResult.issues.map(issue => <Text key={`${issue.row}-${issue.message}`} style={styles.legacyImportIssue}>Linha {issue.row}: {issue.message}</Text>)}
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </>
              ) : null}

              {legacyMode === 'manual' ? (
                <>
                  <Text style={styles.fieldLabel}>Valor do débito</Text>
                  <TextInput value={legacyAmount} onChangeText={value => setLegacyAmount(maskCurrency(value))} placeholder="R$ 0,00" keyboardType="number-pad" style={styles.input} />

                  <Text style={styles.fieldLabel}>Data de vencimento original</Text>
                  <TextInput value={legacyDueDate} onChangeText={value => setLegacyDueDate(maskBrazilianDate(value))} placeholder="DD/MM/AAAA" keyboardType="number-pad" maxLength={10} style={styles.input} />

                  <Text style={styles.fieldLabel}>Tipo de negociação</Text>
                  <View style={styles.legacyChips}>
                    <Pressable onPress={() => setLegacyNegotiationType('none')} style={[styles.legacyChip, legacyNegotiationType === 'none' && styles.legacyChipOn]}><Text style={[styles.legacyChipText, legacyNegotiationType === 'none' && styles.legacyChipTextOn]}>Nenhuma</Text></Pressable>
                    <Pressable onPress={() => setLegacyNegotiationType('private')} style={[styles.legacyChip, legacyNegotiationType === 'private' && styles.legacyChipOn]}><Text style={[styles.legacyChipText, legacyNegotiationType === 'private' && styles.legacyChipTextOn]}>Negociado entre as partes</Text></Pressable>
                    <Pressable onPress={() => setLegacyNegotiationType('judicial')} style={[styles.legacyChip, legacyNegotiationType === 'judicial' && styles.legacyChipOn]}><Text style={[styles.legacyChipText, legacyNegotiationType === 'judicial' && styles.legacyChipTextOn]}>Negociado judicialmente</Text></Pressable>
                  </View>

                  {legacyNegotiationType === 'judicial' ? (
                    <>
                      <Text style={styles.fieldLabel}>Número do processo</Text>
                      <TextInput value={legacyProcessNumber} onChangeText={setLegacyProcessNumber} placeholder="0000000-00.0000.0.00.0000" style={styles.input} />
                    </>
                  ) : null}

                  <Text style={styles.fieldLabel}>Observação (opcional)</Text>
                  <TextInput value={legacyNotes} onChangeText={setLegacyNotes} placeholder="Detalhes adicionais sobre o débito" multiline numberOfLines={3} style={styles.justificationInput} />

                  <Pressable onPress={() => setLegacyAlreadyNegotiated(current => !current)} style={styles.checkboxRow}>
                    <View style={styles.checkbox}><Text style={legacyAlreadyNegotiated ? styles.checkboxChecked : styles.checkboxUnchecked}>{legacyAlreadyNegotiated ? '☑' : '☐'}</Text></View>
                    <Text style={styles.checkboxLabel}>Este débito já foi negociado (congelar valor). Se a negociação for cancelada futuramente, o sistema retoma o cálculo diário de multa e mora.</Text>
                  </Pressable>

                  {legacyAlreadyNegotiated ? (
                    <>
                      <Text style={styles.fieldLabel}>Valor pago até o momento (opcional)</Text>
                      <TextInput value={legacyPaidBefore} onChangeText={value => setLegacyPaidBefore(maskCurrency(value))} placeholder="R$ 0,00" keyboardType="number-pad" style={styles.input} />
                      <Text style={styles.fieldLabel}>Valor em aberto (a parcelar)</Text>
                      <TextInput value={legacyNegotiatedTotal} onChangeText={value => setLegacyNegotiatedTotal(maskCurrency(value))} placeholder="R$ 0,00" keyboardType="number-pad" style={styles.input} />
                      {currencyToCents(legacyAmount)-currencyToCents(legacyPaidBefore)-currencyToCents(legacyNegotiatedTotal)>0&&currencyToCents(legacyNegotiatedTotal)>0?<Text style={styles.legacyHint}>Redução negociada: {money(currencyToCents(legacyAmount)-currencyToCents(legacyPaidBefore)-currencyToCents(legacyNegotiatedTotal))} (dívida original − valor pago − valor em aberto).</Text>:null}
                      <View style={styles.formRow}>
                        <View style={styles.field}>
                          <Text style={styles.fieldLabel}>Quantidade de parcelas</Text>
                          <TextInput value={legacyInstallments} onChangeText={setLegacyInstallments} keyboardType="number-pad" style={styles.input} />
                        </View>
                        <View style={styles.field}>
                          <Text style={styles.fieldLabel}>Primeira parcela</Text>
                          <TextInput value={legacyFirstDueDate} onChangeText={value => setLegacyFirstDueDate(maskBrazilianDate(value))} placeholder="DD/MM/AAAA" keyboardType="number-pad" maxLength={10} style={styles.input} />
                        </View>
                      </View>
                    </>
                  ) : null}

                  <View style={styles.modalActions}>
                    <Pressable onPress={resetLegacyForm} style={styles.cancelButton}><Text style={styles.cancelButtonText}>Cancelar</Text></Pressable>
                    <Pressable
                      onPress={createLegacyDebt}
                      disabled={
                        legacySubmitting || !legacySelectedPersonId || currencyToCents(legacyAmount) <= 0 || !brazilianDateToIso(legacyDueDate) ||
                        (legacyNegotiationType === 'judicial' && !legacyProcessNumber.trim()) ||
                        (legacyAlreadyNegotiated && (currencyToCents(legacyNegotiatedTotal) <= 0 || !brazilianDateToIso(legacyFirstDueDate)))
                      }
                      style={[styles.submitButton, (legacySubmitting || !legacySelectedPersonId) && styles.submitButtonDisabled]}
                    >
                      <Text style={styles.submitButtonText}>{legacySubmitting ? 'Salvando...' : 'Cadastrar débito antigo'}</Text>
                    </Pressable>
                  </View>
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </ScrollView>
    <AppDialog visible={!!agreementAsk} title={agreementAsk?agreementAskText[agreementAsk.action].title:''} message={agreementAsk?agreementAskText[agreementAsk.action].message:''} confirmLabel={agreementAsk?agreementAskText[agreementAsk.action].label:undefined} cancelLabel="Cancelar" onConfirm={()=>{const current=agreementAsk;setAgreementAsk(null);if(current)void agreementAction(current.agreement,current.action);}} onClose={()=>setAgreementAsk(null)}/>
    <FeatureTour steps={tourSteps} visible={tourOpen} onClose={closeTour} onStepChange={step=>scrollToSection(step.key)}/>
    </>;
}

const styles = StyleSheet.create({
  container: { width: '100%', alignSelf: 'center', padding: 24, paddingBottom: 50, gap: 14 },
  containerMobile:{paddingHorizontal:14,paddingTop:18,paddingBottom:34},
  eyebrow: { color: colors.primary, fontWeight: '900' },
  title: { color: colors.ink, fontSize: 28, fontWeight: '900' },
  subtitle: { color: colors.muted, lineHeight: 22 },
  headerRow:{flexDirection:'row',alignItems:'flex-start',gap:12,flexWrap:'wrap'},
  tourButton:{borderWidth:1,borderColor:colors.primary,borderRadius:20,paddingHorizontal:14,paddingVertical:9,backgroundColor:colors.softBlue},tourButtonText:{color:colors.primaryDark,fontWeight:'900',fontSize:13},tourHighlight:{borderWidth:2,borderColor:colors.primary,borderRadius:16,padding:6,margin:-6},
  updateBox: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14, borderWidth: 1, borderColor: '#b8d6c1', backgroundColor: colors.softGreen, borderRadius: 10, padding: 14 },
  updateCopy: { flex: 1, minWidth: 240 }, updateAction: { minWidth: 170 },
  updateTitle: { color: colors.green, fontWeight: '900' }, updateText: { color: colors.muted, lineHeight: 20, marginTop: 3 }, updateDate: { color: colors.ink, fontWeight: '800', marginTop: 5 },
  error: { color: colors.red, fontWeight: '800' },
  notice: { color: colors.green, fontWeight: '800' },
  summaryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  summary: { flex: 1, minWidth: 140, borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: '#fff', padding: 12 },
  summaryValue: { color: colors.ink, fontSize: 18, fontWeight: '900' }, summaryLabel: { color: colors.muted, marginTop: 2, fontSize: 13 },
  summaryTotal: { flex: 1, minWidth: 140, borderRadius: 8, backgroundColor: colors.red, padding: 12 },
  summaryTotalValue: { color: '#fff', fontSize: 21, fontWeight: '900' }, summaryTotalLabel: { color: '#fff', marginTop: 3 },
  agreements:{gap:8},sectionTitle:{color:colors.ink,fontSize:20,fontWeight:'900'},sectionHint:{color:colors.muted,lineHeight:20,marginBottom:3},agreementCard:{gap:13,borderWidth:1,borderColor:colors.border,borderRadius:11,backgroundColor:'#fff',padding:16},agreementCardDanger:{borderColor:colors.red,backgroundColor:'#fffafa'},agreementHeader:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',gap:10},grow:{flex:1,minWidth:220},agreementCode:{color:colors.primary,fontSize:12,fontWeight:'900'},agreementTitle:{color:colors.ink,fontSize:18,fontWeight:'900',marginTop:3},agreementStatus:{color:colors.primaryDark,backgroundColor:colors.softBlue,paddingHorizontal:10,paddingVertical:6,borderRadius:9,overflow:'hidden',fontWeight:'900'},agreementStatusDanger:{color:'#fff',backgroundColor:colors.red},agreementStatusSuccess:{color:'#fff',backgroundColor:colors.green},agreementValues:{flexDirection:'row',flexWrap:'wrap',gap:8},agreementValueBoxCompact:{minWidth:0,flexBasis:'47%'},agreementValueBox:{flexGrow:1,minWidth:165,borderWidth:1,borderColor:colors.border,borderRadius:8,backgroundColor:'#f8fafc',padding:11},valueLabel:{color:colors.muted,fontSize:13,fontWeight:'800'},valueText:{color:colors.ink,fontSize:17,fontWeight:'900',marginTop:4},valueStrong:{color:colors.primaryDark,fontSize:19,fontWeight:'900',marginTop:4},discountValue:{color:colors.green,fontSize:17,fontWeight:'900',marginTop:4},agreementInfo:{gap:5,borderLeftWidth:3,borderLeftColor:colors.primary,paddingLeft:11},infoText:{color:colors.muted,lineHeight:20},infoStrong:{color:colors.ink,fontWeight:'800'},agreementSection:{borderTopWidth:1,borderTopColor:colors.border,paddingTop:11,gap:7},agreementSectionTitle:{color:colors.ink,fontSize:16,fontWeight:'900'},detailRow:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',gap:10,borderWidth:1,borderColor:colors.border,borderRadius:8,padding:10},detailTitle:{color:colors.ink,fontWeight:'900'},detailMeta:{color:colors.muted,fontSize:13,marginTop:3},detailAmounts:{minWidth:210,alignItems:'flex-end'},detailTotal:{color:colors.red,fontWeight:'900',marginTop:3},installmentTrigger:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:8,borderTopWidth:1,borderTopColor:colors.border,paddingTop:11},installmentHeader:{flex:1,flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:8},installmentModalList:{gap:8},progress:{color:colors.primaryDark,fontWeight:'900'},installmentValue:{color:colors.ink,fontWeight:'900',minWidth:95,textAlign:'right'},installmentStatus:{color:colors.primaryDark,backgroundColor:colors.softBlue,paddingHorizontal:8,paddingVertical:5,borderRadius:8,overflow:'hidden',fontSize:12,fontWeight:'900',minWidth:120,textAlign:'center'},installmentPaid:{color:colors.green,backgroundColor:colors.softGreen},installmentOverdue:{color:'#fff',backgroundColor:colors.red},installmentCanceled:{color:'#fff',backgroundColor:colors.red},breachBox:{borderWidth:1,borderColor:colors.red,borderRadius:8,backgroundColor:'#fff1f1',padding:11},breachTitle:{color:colors.red,fontWeight:'900'},riskBox:{borderWidth:1,borderColor:colors.amber,borderRadius:8,backgroundColor:'#fff8e6',padding:11,gap:2},riskTitle:{color:colors.amber,fontWeight:'900'},breachText:{color:colors.ink,lineHeight:20,marginTop:4},agreementActions:{flexDirection:'row',justifyContent:'flex-end',flexWrap:'wrap',gap:8},smallAction:{minWidth:170},smallActionCompact:{flexGrow:1,minWidth:140},acceptAction:{flexGrow:1,minWidth:260},
  ownedElsewhereSection: { gap: 10, marginTop: 22, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 18 },
  unitsSection: { gap: 14 },
  // Os cards de apartamento eram irmãos diretos sem gap, então encostavam um no
  // outro e a lista virava um bloco só. Espaçamento + sombra + faixa lateral dão
  // o limite de onde um apartamento termina e o próximo começa.
  unitsList: { gap: 18 },
  searchBox: { gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 11, backgroundColor: '#fff', padding: 14 },
  searchField: { gap: 4 },
  searchSide: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6 },
  correctionWarning: { color: '#9a3412', fontWeight: '800', fontSize: 12, marginTop: 4 },
  filterChip: { borderWidth: 1, borderColor: colors.border, borderRadius: 20, paddingHorizontal: 13, paddingVertical: 8, backgroundColor: '#fff' },
  filterChipOn: { borderColor: colors.primary, backgroundColor: colors.softBlue },
  filterChipText: { color: colors.muted, fontWeight: '800' },
  filterChipTextOn: { color: colors.primaryDark },
  clearFilter: { paddingHorizontal: 10, paddingVertical: 8 },
  clearFilterText: { color: colors.primary, fontWeight: '900' },
  searchResult: { color: colors.muted, fontWeight: '800' },
  unitCard: { borderWidth: 1, borderColor: colors.border, borderLeftWidth: 5, borderLeftColor: colors.primary, borderRadius: 11, backgroundColor: '#fff', overflow: 'hidden', shadowColor: '#0f172a', shadowOpacity: 0.08, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 2 },
  unitHeader: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 16, backgroundColor: '#dbeaf7' },
  unitIdentity: { flex: 1, minWidth: 190 }, unitLabel: { color: colors.primary, fontSize: 12, fontWeight: '900' }, unitTitle: { color: colors.ink, fontSize: 21, fontWeight: '900', marginTop: 2 },
  unitTotalBox: { minWidth: 190, alignItems: 'flex-end' }, openBadge: { color: '#fff', backgroundColor: colors.red, fontWeight: '900', paddingHorizontal: 9, paddingVertical: 4, borderRadius: 12, overflow: 'hidden', marginBottom: 7 }, unitTotalLabel: { color: colors.muted, fontWeight: '800' }, unitTotal: { color: colors.red, fontSize: 22, fontWeight: '900', marginTop: 2 },
  // Divisor grosso entre moradores do mesmo apartamento: com 1px o proprietário
  // e o inquilino pareciam um bloco contínuo de informação.
  personCard: { borderTopWidth: 6, borderTopColor: '#eef2f7' },
  personHeader: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 14, backgroundColor: '#f7f9fc' },
  personRole: { color: colors.primary, fontSize: 11, fontWeight: '900', letterSpacing: 0.5 },
  personName: { color: colors.ink, fontSize: 17, fontWeight: '900', marginTop: 2 },
  personTotalBox: { alignItems: 'flex-end' },
  personOpenBadge: { color: '#fff', backgroundColor: colors.red, fontWeight: '900', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, overflow: 'hidden', marginBottom: 5, fontSize: 12 },
  personTotal: { color: colors.red, fontSize: 17, fontWeight: '900' },
  unitActions:{flexDirection:'row',flexWrap:'wrap',justifyContent:'flex-end',gap:8,padding:12,borderTopWidth:1,borderTopColor:colors.border},secondaryAction:{minHeight:42,justifyContent:'center',paddingHorizontal:14,borderWidth:1,borderColor:colors.primary,borderRadius:8},secondaryActionText:{color:colors.primary,fontWeight:'900'},primaryAction:{minHeight:42,justifyContent:'center',paddingHorizontal:14,backgroundColor:colors.primary,borderRadius:8},primaryActionText:{color:'#fff',fontWeight:'900'},proposalForm:{padding:14,backgroundColor:'#f8fafc',borderTopWidth:1,borderTopColor:colors.border},proposalTitle:{color:colors.ink,fontSize:17,fontWeight:'900'},formRow:{flexDirection:'row',flexWrap:'wrap',alignItems:'flex-end',gap:10,marginTop:10},field:{flex:1,minWidth:180},fieldLabel:{color:colors.ink,fontWeight:'800',marginBottom:5},input:{minHeight:50,borderWidth:1,borderColor:colors.border,borderRadius:8,backgroundColor:'#fff',paddingHorizontal:11},formButton:{minWidth:170},formHint:{color:colors.muted,marginTop:9},
  debtTableTrigger: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, paddingHorizontal: 16, borderTopWidth: 1, borderTopColor: colors.border },
  debtTableTriggerText: { color: colors.primary, fontWeight: '800' },
  debtChevron: { color: colors.primary, fontWeight: '800', fontSize: 13 },
  legacyTag: { color: '#7a4d00', backgroundColor: '#fff3d6', alignSelf: 'flex-start', fontSize: 10, fontWeight: '900', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: 'hidden', marginTop: 4 },
  legacyTagJudicial: { color: '#fff', backgroundColor: colors.lilac },
  lateRow: { backgroundColor: '#fff4f4' }, paidRow: { backgroundColor: '#f3faf5' }, openRow: { backgroundColor: '#fff9e6' }, statusLate: { color: colors.red }, statusPaid: { color: colors.green }, statusOpen: { color: colors.amber },
  tableScroll: { flexGrow: 1, justifyContent: 'center' },
  table: { minWidth: 1480 }, tableRow: { flexDirection: 'row', minHeight: 54, alignItems: 'center', borderTopWidth: 1, borderTopColor: colors.border },
  tableHeader: { minHeight: 46, backgroundColor: '#f5f7fa' }, headerCell: { width: 148, paddingHorizontal: 10, color: colors.muted, fontSize: 12, fontWeight: '900' },
  cell: { width: 148, paddingHorizontal: 10, color: colors.ink, fontWeight: '700' }, referenceCell: { width: 170 }, reference: { fontWeight: '900' }, amount: { color: colors.red, fontWeight: '900' },
  cellText: { color: colors.ink, fontWeight: '700' },
  referenceCellWrap: { width: 170, paddingHorizontal: 10 },
  payerCell: { width: 220 },
  alignRight: { textAlign: 'right' }, alignCenter: { textAlign: 'center' },
  status: { color: colors.primaryDark },
  actionsCell: { width: 260 }, actionsCellRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  rowActionBtn: { borderWidth: 1, borderColor: colors.primary, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5 },
  rowActionText: { color: colors.primary, fontWeight: '800', fontSize: 12 },
  rowActionBtnDanger: { borderWidth: 1, borderColor: colors.red, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5 },
  rowActionTextDanger: { color: colors.red, fontWeight: '800', fontSize: 12 },
  adjustmentsList: { marginTop: 4, gap: 2 },
  adjustmentText: { color: colors.muted, fontSize: 11, lineHeight: 14 },
  inputDisabled: { backgroundColor: '#f1f3f6', color: colors.muted },
  personTableModalContent: { backgroundColor: '#fff', borderRadius: 14, padding: 20, width: '95%', maxWidth: 1000, maxHeight: '85%', gap: 14 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  modalContent: { backgroundColor: '#fff', borderRadius: 14, padding: 20, width: '90%', maxWidth: 400, gap: 14 },
  installmentsModalContent: { backgroundColor: '#fff', borderRadius: 14, padding: 20, width: '90%', maxWidth: 460, maxHeight: '85%', gap: 14 },
  modalScrollBody: { flexShrink: 1 },
  editModalBody: { gap: 14 },
  modalHeaderRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  modalTitleFlex: { flex: 1 },
  modalCloseButton: { minWidth: 30, minHeight: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: '#f1f3f6' },
  modalCloseButtonText: { color: colors.ink, fontSize: 15, fontWeight: '900', lineHeight: 15 },
  modalTitle: { color: colors.ink, fontSize: 20, fontWeight: '900' },
  justificationInput: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 11, minHeight: 100, color: colors.ink, textAlignVertical: 'top' },
  checkboxRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  checkbox: { padding: 4 },
  checkboxUnchecked: { fontSize: 18, color: colors.muted },
  checkboxChecked: { fontSize: 18, color: colors.green },
  checkboxLabel: { flex: 1, color: colors.ink, fontSize: 14, lineHeight: 20 },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 10 },
  cancelButton: { flex: 1, minHeight: 42, justifyContent: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: 8 },
  cancelButtonText: { color: colors.ink, fontWeight: '900', textAlign: 'center' },
  submitButton: { flex: 1, minHeight: 42, justifyContent: 'center', backgroundColor: colors.green, borderRadius: 8 },
  submitButtonDisabled: { opacity: 0.5 },
  issueButton: { backgroundColor: colors.attention },
  issueButtonText: { color: colors.attentionInk },
  submitButtonText: { color: '#fff', fontWeight: '900', textAlign: 'center' },
  legacyTrigger: { alignSelf: 'flex-start', minWidth: 220 },
  legacyModalContent: { backgroundColor: '#fff', borderRadius: 14, padding: 20, width: '92%', maxWidth: 480, maxHeight: '88%' },
  legacyHint: { color: colors.muted, lineHeight: 20 },
  legacyPersonSelected: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.softBlue, borderRadius: 8, padding: 11 },
  legacyPeopleList: { gap: 7, maxHeight: 220 },
  legacyPersonOption: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 11, backgroundColor: '#fff' },
  legacyPersonName: { color: colors.ink, fontWeight: '900' },
  legacyPersonMeta: { color: colors.muted, fontSize: 13, marginTop: 3 },
  legacyChangePerson: { color: colors.primary, fontWeight: '900' },
  legacyChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  legacyChip: { borderWidth: 1, borderColor: colors.border, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 9, backgroundColor: '#fff' },
  legacyChipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  legacyChipText: { color: colors.muted, fontWeight: '800', fontSize: 13 },
  legacyChipTextOn: { color: '#fff' },
  legacyImportBox: { gap: 8, padding: 12, backgroundColor: '#f8fafc', borderWidth: 1, borderColor: colors.border, borderRadius: 8 },
  legacyImportTitle: { color: colors.ink, fontWeight: '900', fontSize: 15 },
  legacyImportPicker: { minHeight: 46, marginTop: 6, marginBottom: 8, borderWidth: 1, borderColor: colors.primary, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.softBlue },
  legacyImportPickerText: { color: colors.primary, fontWeight: '900' },
  legacyImportResult: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10, gap: 4 },
  legacyImportIssue: { color: colors.red, fontSize: 13 },
});
