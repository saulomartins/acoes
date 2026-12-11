import React, { useCallback, useContext, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../ui/text';
import { apiRequest } from '../api/client';
import { AuthContext } from '../context/AuthContext';
import { AppButton, EmptyState, Field, Panel, TextField } from '../ui/components';
import { ComboBox } from '../ui/ComboBox';
import { colors } from '../ui/theme';
import { useBreakpoint } from '../ui/responsive';
import { FormGrid, FormFieldFull, CardGrid } from '../ui/grid';
import { maskBrazilianMonth, brazilianMonthToIso, formatBrazilianMonth } from '../utils/date';
import FeatureTour, { type TourStep } from '../ui/FeatureTour';
import { useSectionTour } from '../ui/useSectionTour';
import TourButton from '../ui/TourButton';

type Provider = { id:string; code:string; name:string; adapterKey:string|null; active:boolean; operational:boolean; requiredFields:string[] };
type Purpose = 'boleto'|'extrato';
type Condominium = {
  id:string; name:string; cnpj:string|null; bank_configuration_id:string|null; bank_configuration_name:string|null; bank_provider:string|null; boleto_sync_mode:'all'|'from_period'|null; boleto_sync_start_period:string|null;
  bank_extrato_configuration_id:string|null; bank_extrato_configuration_name:string|null; bank_extrato_enabled:boolean;
};
type BankConfiguration = {
  id:string; name:string; provider:string; bank_id:string; bank_name:string; adapter_key:string|null; client_id:string|null; cert_path:string|null; key_path:string|null;
  base_url:string|null; token_path:string|null; scopes:string|null; extra_config:Record<string,unknown>;
  enabled:boolean; condominiums:Array<{id:string;name:string;purpose:Purpose}>;
};

const defaults:Record<string,{baseUrl:string;tokenPath:string;scopes:string}> = {
  inter: { baseUrl:'https://cdpj.partners.bancointer.com.br', tokenPath:'/oauth/v2/token', scopes:'boleto-cobranca.write boleto-cobranca.read' },
  banco_do_brasil: { baseUrl:'https://api.bb.com.br', tokenPath:'', scopes:'' },
  bradesco: { baseUrl:'', tokenPath:'', scopes:'' },
  outro: { baseUrl:'', tokenPath:'', scopes:'' },
};

const B=({children}:{children:React.ReactNode})=><Text style={{fontWeight:'700'}}>{children}</Text>;

export default function BankIntegration({ navigation, route }:any) {
  const section = route?.params?.section || 'configurations';
  const { userToken } = useContext(AuthContext);
  const { scrollRef, tourOpen, registerSection, scrollToSection, openTour, closeTour, isActive } = useSectionTour();
  const [providers,setProviders]=useState<Provider[]>([]);
  const [configurations,setConfigurations]=useState<BankConfiguration[]>([]);
  const [condominiums,setCondominiums]=useState<Condominium[]>([]);
  const [editingId,setEditingId]=useState<string|null>(null);
  const [name,setName]=useState(''); const [provider,setProvider]=useState('inter'); const [bankId,setBankId]=useState('');
  const [newBankName,setNewBankName]=useState('');
  const [clientId,setClientId]=useState(''); const [clientSecret,setClientSecret]=useState('');
  const [certPath,setCertPath]=useState('./certs/inter.crt'); const [keyPath,setKeyPath]=useState('./certs/inter.key');
  const [baseUrl,setBaseUrl]=useState(defaults.inter.baseUrl); const [tokenPath,setTokenPath]=useState(defaults.inter.tokenPath);
  const [scopes,setScopes]=useState(defaults.inter.scopes); const [enabled,setEnabled]=useState(true);
  const [selectedCondominiumId,setSelectedCondominiumId]=useState('');
  const [selectedConfigurationId,setSelectedConfigurationId]=useState('');
  const [linkPurposes,setLinkPurposes]=useState<Set<Purpose>>(()=>new Set(['boleto','extrato']));
  const [syncMode,setSyncMode]=useState<'all'|'from_period'>('all');
  const [syncStartPeriod,setSyncStartPeriod]=useState('');
  const [loading,setLoading]=useState(false); const [error,setError]=useState(''); const [notice,setNotice]=useState('');
  const [guideOpen,setGuideOpen]=useState(false);
  const [testingId,setTestingId]=useState<string|null>(null);
  const [testResults,setTestResults]=useState<Record<string,{ok:boolean;message:string}>>({});

  const load=useCallback(async()=>{if(!userToken)return;setLoading(true);setError('');try{
    const [p,b,c]=await Promise.all([
      apiRequest<{providers:Provider[]}>('/bank-configurations/providers',userToken),
      apiRequest<{configurations:BankConfiguration[]}>('/bank-configurations',userToken),
      apiRequest<{condominiums:Condominium[]}>('/condominiums',userToken),
    ]);setProviders(p.providers);setConfigurations(b.configurations);setCondominiums(c.condominiums);if(!bankId){const initial=p.providers.find(x=>x.code==='inter')||p.providers[0];if(initial){setBankId(initial.id);setProvider(initial.adapterKey||'outro')}}
  }catch(e){setError(e instanceof Error?e.message:'Falha ao carregar gestão bancária.')}finally{setLoading(false)}},[userToken,bankId]);
  useEffect(()=>{load()},[load]);

  const reset=()=>{setEditingId(null);setName('');setProvider('inter');setClientId('');setClientSecret('');setCertPath('./certs/inter.crt');setKeyPath('./certs/inter.key');setBaseUrl(defaults.inter.baseUrl);setTokenPath(defaults.inter.tokenPath);setScopes(defaults.inter.scopes);setEnabled(true)};

  // Opções dos comboboxes. A segunda linha (description) repete o que os
  // cartões antigos mostravam, para não perder informação ao fechar a lista.
  const bankOptions=providers.filter(item=>item.active).map(item=>({value:item.id,label:item.name,description:item.operational?'Operacional':'Adaptador pendente'}));
  const condominiumOptions=condominiums.map(item=>({value:item.id,label:item.name,description:`Boleto: ${item.bank_configuration_name||'nenhuma configuração'} · Extrato: ${item.bank_extrato_configuration_name||'nenhuma configuração'}`}));
  const configurationOptions=configurations.map(item=>({value:item.id,label:item.name,description:`${item.bank_name||item.provider} · ${item.enabled?'ativa':'desabilitada'} · Vínculos: ${item.condominiums.map(c=>c.purpose==='extrato'?`${c.name} (extrato)`:c.name).join(', ')||'nenhum'}`}));

  // Escolher o condomínio também carrega o vínculo e o modo de busca atuais
  // para pré-preencher o formulário — como o vínculo agora pode cobrir as
  // duas finalidades de uma vez, a pré-carga prioriza os dados de boleto
  // (mais comum) e cai para os de extrato só se boleto não estiver marcado.
  const applyLinkDefaults=(item:Condominium,purposes:Set<Purpose>)=>{
    const primary=purposes.has('boleto')?'boleto':'extrato';
    setSelectedConfigurationId((primary==='extrato'?item.bank_extrato_configuration_id:item.bank_configuration_id)||'');
    setSyncMode(item.boleto_sync_mode==='from_period'?'from_period':'all');
    setSyncStartPeriod(formatBrazilianMonth(item.boleto_sync_start_period));
  };
  const chooseCondominium=(id:string)=>{const item=condominiums.find(x=>x.id===id);if(!item)return;setSelectedCondominiumId(id);applyLinkDefaults(item,linkPurposes)};
  // Mantém sempre ao menos uma finalidade marcada — o vínculo precisa servir
  // para algo.
  const togglePurpose=(purpose:Purpose)=>{setLinkPurposes(current=>{const next=new Set(current);if(next.has(purpose)){if(next.size>1)next.delete(purpose)}else{next.add(purpose)}return next})};
  const chooseProvider=(id:string)=>{const bank=providers.find(x=>x.id===id);if(!bank)return;setBankId(id);const adapter=bank.adapterKey||'outro';setProvider(adapter);const value=defaults[adapter]||defaults.outro;setBaseUrl(value.baseUrl);setTokenPath(value.tokenPath);setScopes(value.scopes);if(adapter!=='inter'){setCertPath('');setKeyPath('')}};
  const edit=(item:BankConfiguration)=>{setEditingId(item.id);setName(item.name);setBankId(item.bank_id);setProvider(item.adapter_key||item.provider);setClientId(item.client_id||'');setClientSecret('');setCertPath(item.cert_path||'');setKeyPath(item.key_path||'');setBaseUrl(item.base_url||'');setTokenPath(item.token_path||'');setScopes(item.scopes||'');setEnabled(item.enabled);setNotice('');setError('')};
  const save=async()=>{if(!userToken||!name.trim())return;setLoading(true);setError('');setNotice('');try{
    const path=editingId?`/bank-configurations/${editingId}`:'/bank-configurations';
    await apiRequest(path,userToken,{method:editingId?'PUT':'POST',body:JSON.stringify({name:name.trim(),bankId,clientId:clientId.trim()||null,clientSecret:clientSecret.trim()||undefined,certPath:certPath.trim()||null,keyPath:keyPath.trim()||null,baseUrl:baseUrl.trim()||null,tokenPath:tokenPath.trim()||null,scopes:scopes.trim()||null,enabled,extraConfig:{}})});
    setNotice('Configuração bancária salva.');reset();await load();
  }catch(e){setError(e instanceof Error?e.message:'Falha ao salvar configuração.')}finally{setLoading(false)}};
  const syncPeriodIso=linkPurposes.has('boleto')&&syncMode==='from_period'?brazilianMonthToIso(syncStartPeriod):null;
  const link=async()=>{if(!userToken||!selectedCondominiumId||!selectedConfigurationId||linkPurposes.size===0)return;if(linkPurposes.has('boleto')&&syncMode==='from_period'&&!syncPeriodIso)return;setLoading(true);setError('');try{
    const response=await apiRequest<{ok:boolean;deleted:number;preserved:number}>(`/bank-configurations/condominiums/${selectedCondominiumId}/link`,userToken,{method:'PUT',body:JSON.stringify({configurationId:selectedConfigurationId,purposes:Array.from(linkPurposes),syncMode,syncStartPeriod:syncPeriodIso?`${syncPeriodIso}-01`:null})});
    const deletionNote=response.deleted?` ${response.deleted} boleto(s) anterior(es) ao período foram excluídos permanentemente do sistema${response.preserved?` (${response.preserved} preservado(s) por estarem vinculados a um acordo de débito)`:''}.`:'';
    setNotice(`Banco vinculado ao condomínio. As operações do síndico usarão esta configuração.${deletionNote}`);await load();
  }catch(e){setError(e instanceof Error?e.message:'Falha ao vincular banco.')}finally{setLoading(false)}};
  const createBank=async()=>{if(!userToken||!newBankName.trim())return;setLoading(true);setError('');try{await apiRequest('/bank-configurations/banks',userToken,{method:'POST',body:JSON.stringify({name:newBankName.trim()})});setNewBankName('');setNotice('Banco cadastrado.');await load()}catch(e){setError(e instanceof Error?e.message:'Falha ao cadastrar banco.')}finally{setLoading(false)}};
  const test=async(id:string)=>{if(!userToken)return;setTestingId(id);setError('');setNotice('');setTestResults(current=>({...current,[id]:{ok:false,message:'Testando conexão com o banco...'}}));try{await apiRequest(`/bank-configurations/${id}/test`,userToken,{method:'POST'});setTestResults(current=>({...current,[id]:{ok:true,message:'Conexão bancária validada com sucesso.'}}))}catch(e){const message=e instanceof Error?e.message:'Falha ao testar a conexão bancária.';setTestResults(current=>({...current,[id]:{ok:false,message}}))}finally{setTestingId(null)}};
  // Aviso automático de pagamento (webhook do Inter): sem ele, o "pago" só
  // chega quando alguém consulta o banco, e o morador que pagou pode receber
  // aviso de vencido.
  type WebhookState={loading:boolean;message:string;ok:boolean;canRegister:boolean};
  const [webhooks,setWebhooks]=useState<Record<string,WebhookState>>({});
  const setWebhook=(id:string,value:WebhookState)=>setWebhooks(current=>({...current,[id]:value}));
  const checkWebhook=async(id:string)=>{if(!userToken)return;setWebhook(id,{loading:true,message:'Consultando o Banco Inter...',ok:false,canRegister:false});try{
    const r=await apiRequest<{registered:boolean;registeredUrl:string|null;matches:boolean;problem:string|null}>(`/bank-configurations/${id}/webhook`,userToken);
    if(r.matches)setWebhook(id,{loading:false,ok:true,canRegister:false,message:'Ativo: o Inter avisa o sistema a cada pagamento.'});
    else if(r.problem)setWebhook(id,{loading:false,ok:false,canRegister:false,message:r.problem});
    else setWebhook(id,{loading:false,ok:false,canRegister:true,message:r.registered?`O Inter está avisando outro endereço (${r.registeredUrl}). Cadastre o deste sistema.`:'Não cadastrado: pagamentos só são percebidos quando alguém consulta o banco.'});
  }catch(e){setWebhook(id,{loading:false,ok:false,canRegister:false,message:e instanceof Error?e.message:'Falha ao consultar o Banco Inter.'})}};
  const registerWebhook=async(id:string)=>{if(!userToken)return;setWebhook(id,{loading:true,message:'Cadastrando no Banco Inter...',ok:false,canRegister:false});try{
    await apiRequest(`/bank-configurations/${id}/webhook`,userToken,{method:'PUT'});
    setWebhook(id,{loading:false,ok:true,canRegister:false,message:'Cadastrado: o Inter passa a avisar o sistema a cada pagamento.'});
  }catch(e){setWebhook(id,{loading:false,ok:false,canRegister:true,message:e instanceof Error?e.message:'Falha ao cadastrar no Banco Inter.'})}};
  const selectedProvider=providers.find(item=>item.id===bankId);

  const pageTitle = section === 'banks' ? 'Cadastro de bancos' : section === 'link' ? 'Vincular banco ao condomínio' : 'Configurações bancárias';
  const activeRoute = section === 'banks' ? 'Banks' : section === 'link' ? 'BankLink' : 'BankConfigurations';

  const banksTourSteps: TourStep[] = [
    { key: 'banks', title: 'Cadastro de bancos', description: 'Cada banco cadastrado aqui fica disponível pra criar configurações bancárias e realizar vínculos com condomínios. O código do banco é gerado automaticamente a partir do nome. Bancos marcados como "Integração operacional" (hoje só o Banco Inter) permitem emitir e testar conexão de verdade; os demais ficam com "adaptador pendente" — dá pra cadastrar a configuração, mas testes e emissões continuam bloqueados até o adaptador ser implementado.' },
  ];
  const configurationsTourSteps: TourStep[] = [
    { key: 'configForm', title: editingId ? 'Editar configuração' : 'Nova configuração bancária', description: 'Escolha um banco cadastrado e dê um nome pra identificar a configuração (ex.: "Templum - Banco Inter"). Pro Banco Inter, Client ID, Client Secret, caminho do certificado e da chave privada são obrigatórios — o Client Secret só é exigido na criação; ao editar, deixar em branco mantém o valor já salvo. URL base, endpoint de autenticação e escopos já vêm preenchidos com os padrões do Inter, mas dá pra ajustar. O botão "Ativa/Desabilitada" controla se essa configuração pode ser escolhida na hora de vincular a um condomínio.' },
    { key: 'configList', title: 'Configurações cadastradas', description: 'Cada card mostra o banco, se a configuração está ativa e quais condomínios já estão vinculados a ela. "Editar" carrega os dados no formulário acima (o Client Secret nunca é reexibido, só substituído). "Testar conexão" só fica disponível pra configurações do Banco Inter que estejam ativas — ele tenta obter um token OAuth de verdade junto à API do banco.' },
  ];
  const linkTourSteps: TourStep[] = [
    { key: 'link', title: 'Vincular banco ao condomínio', description: '1) Finalidade: cobrança e extrato vêm marcados por padrão, porque a grande maioria dos condomínios usa o mesmo vínculo pras duas coisas — um clique já resolve. Só desmarque uma se esse condomínio precisar de configurações bancárias diferentes por finalidade. 2) Escolha o condomínio. 3) Escolha a configuração bancária cadastrada que ele vai usar — é essa configuração que o síndico do condomínio passa a usar pra emitir/sincronizar boletos e/ou importar extrato, conforme a finalidade marcada. 4) Se "Cobrança" estiver marcada, defina o período de busca de boletos: "Buscar todos os boletos" traz todo o histórico disponível no banco; "Buscar a partir de um período" ignora o que veio antes do mês informado e, ao salvar, apaga permanentemente do sistema qualquer boleto já importado com vencimento anterior a esse mês (inclusive os já pagos) — exceto os que estão vinculados a um acordo de débito em andamento, que são preservados.' },
  ];
  const tourSteps = section === 'banks' ? banksTourSteps : section === 'link' ? linkTourSteps : configurationsTourSteps;

  return <><ScrollView ref={scrollRef} contentContainerStyle={s.container}>
    <View style={s.headerRow}>
      <View style={s.grow}>
        <Text style={s.eyebrow}>Admin geral</Text><Text style={s.title}>Gestão de bancos</Text>
        <Text style={s.subtitle}>{pageTitle}</Text>
      </View>
      <TourButton onPress={openTour}/>
    </View>
    {error?<Text style={s.error}>{error}</Text>:null}{notice?<Text style={s.success}>{notice}</Text>:null}

    <Panel>
      <Pressable onPress={()=>setGuideOpen(v=>!v)}><Text style={s.heading}>{guideOpen?'▾':'▸'} Como configurar a integração bancária (passo a passo)</Text></Pressable>
      {guideOpen?<View>
        <Text style={s.meta}>São três peças: a <B>aplicação no banco</B>, a <B>configuração</B> aqui em "Configurações" e o <B>vínculo</B> ao condomínio em "Vincular banco". Erro em qualquer uma quebra boleto ou extrato.</Text>
        <Text style={s.label}>1. Aplicação no banco (Banco Inter)</Text>
        <Text style={s.meta}>Internet Banking Empresas → Integrar → Nova Integração. Marque <B>todos os escopos de uma vez</B> (<B>boleto-cobranca.write</B>, <B>boleto-cobranca.read</B> e <B>extrato.read</B>): o Inter em geral não deixa acrescentar depois. Copie o <B>Client ID</B> e o <B>Client Secret</B> na hora e guarde em local seguro (<B>o Inter não mostra o secret de novo</B>) e baixe o <B>certificado (.crt)</B> e a <B>chave (.key)</B>.</Text>
        <Text style={s.label}>Onde conseguir o valor de cada campo</Text>
        <Text style={s.meta}><B>Client ID</B> e <B>Client Secret</B>: gerados pelo banco quando a aplicação/integração é criada (no Inter: Integrar → Nova Integração). O Secret aparece <B>uma única vez</B>; se perdeu, gere um novo no painel do banco e informe aqui. Para trocar depois, edite a configuração e <B>preencha os dois campos juntos</B>.{'\n'}<B>Caminho do certificado</B> e <B>da chave</B>: o certificado (.crt) e a chave (.key) são baixados no painel do banco ao criar a aplicação. Depois de copiados para o servidor (passo 2), o valor do campo é o caminho onde ficaram, ex.: <B>/data/certs/nome.crt</B> e <B>/data/certs/nome.key</B>. Sempre o par da <B>mesma aplicação</B>.{'\n'}<B>URL base da API</B>: endereço da API do banco, publicado na documentação do desenvolvedor. Banco Inter: <B>https://cdpj.partners.bancointer.com.br</B>{'\n'}<B>Endpoint de autenticação</B>: caminho do token OAuth, também na documentação do banco. Banco Inter: <B>/oauth/v2/token</B>{'\n'}<B>Escopos da API</B>: permissões pedidas ao banco, separadas por espaço, e precisam estar <B>habilitadas na aplicação</B>. Banco Inter: <B>boleto-cobranca.write boleto-cobranca.read</B> (cobrança) e <B>extrato.read</B> (extrato e saldo).{'\n'}<B>Outros bancos</B> (Banco do Brasil, Bradesco): pegue esses valores no portal do desenvolvedor do próprio banco. O cadastro aceita, mas o sistema só emite boleto e lê extrato do <B>Inter</B> por enquanto.</Text>
        <Text style={s.label}>2. Certificado e chave no servidor</Text>
        <Text style={s.meta}>Os arquivos <B>não vão pelo app nem pelo Git</B>. Devem ser copiados para o volume <B>/data/certs/</B> do servidor de produção (Railway, serviço <B>acoes</B>) via <B>railway ssh</B>. Passo a passo no arquivo externals/TUTORIAL_INTEGRACAO_BANCARIA.md. Use um <B>nome diferente para cada aplicação</B> e não sobrescreva arquivos em uso.</Text>
        <Text style={s.label}>3. Configuração (aba Configurações)</Text>
        <Text style={s.meta}><B>Caminho do certificado e da chave</B>: sempre <B>absolutos em produção</B>, por exemplo <B>/data/certs/inter-unificado.crt</B> (o formato ./certs/... só existe no computador de desenvolvimento). <B>Escopos</B>: exatamente os habilitados no banco. <B>Client Secret vazio na edição mantém o secret antigo</B>: se você trocar o Client ID, informe também o novo Client Secret. Evite várias configurações com nomes parecidos; desative as antigas.</Text>
        <Text style={s.label}>4. Vínculo (aba Vincular banco)</Text>
        <Text style={s.meta}>Marque <B>Cobrança (boletos)</B> e/ou <B>Extrato bancário</B>, escolha o condomínio e <B>confira o Client ID</B> da configuração antes de salvar. <B>Sem vínculo de extrato</B>, a Prestação de contas não traz despesas nem saldo. O período de busca de boletos "a partir de um mês" <B>exclui permanentemente</B> boletos anteriores já importados.</Text>
        <Text style={s.label}>5. Teste</Text>
        <Text style={s.meta}>Use <B>Testar conexão</B> na configuração; depois, em Prestação de contas, <B>Preencher dados do mês</B> e <B>Baixar extrato em PDF</B>.</Text>
        <Text style={s.label}>6. Aviso automático de pagamento</Text>
        <Text style={s.meta}>No card da configuração, use <B>Conferir aviso automático de pagamento</B> e, se não estiver ativo, <B>Cadastrar aviso no Banco Inter</B>. Com ele, o Inter avisa o sistema na hora em que um boleto é pago. Sem ele, o pagamento só é percebido quando alguém consulta o banco (o sistema consulta antes de mandar aviso de vencido, mas a baixa demora mais). O servidor precisa das variáveis <B>INTER_WEBHOOK_SECRET</B> e <B>API_PUBLIC_URL</B> (endereço HTTPS da API).</Text>
        <Text style={s.label}>Erros comuns</Text>
        <Text style={s.meta}><B>"Nenhuma integração bancária de extrato configurada"</B>: falta o vínculo de extrato (passo 4).{'\n'}<B>"Certificado do Banco Inter não encontrado"</B>: caminho errado ou arquivo fora de /data/certs (passos 2 e 3).{'\n'}<B>"requested scope is not registered for this client"</B>: escopo não habilitado no banco, escopo digitado diferente, ou Client ID trocado sem informar o novo Client Secret.{'\n'}<B>"Integração Banco Inter desabilitada ou incompleta"</B>: configuração inativa ou campo obrigatório vazio.</Text>
        <Text style={s.small}>Só o <B>Banco Inter</B> tem adaptador operacional. Outros bancos podem ser cadastrados e vinculados, mas não emitem boleto nem leem extrato até o adaptador ser desenvolvido.</Text>
      </View>:null}
    </Panel>

    {section==='banks'?<View ref={registerSection('banks')} style={[isActive('banks')&&s.tourHighlight]}><Panel><Text style={s.heading}>Cadastro de bancos</Text><Text style={s.meta}>Bancos cadastrados ficam disponíveis para criar configurações e realizar vínculos.</Text><TextField label="Nome do banco" value={newBankName} onChangeText={setNewBankName} placeholder="Ex.: Banco Inter"/><AppButton title="Cadastrar banco" onPress={createBank} disabled={loading||!newBankName.trim()}/><CardGrid columns={{mobile:1,tablet:2,desktop:3}}>{providers.map(item=><View key={item.id} style={s.option}><Text style={s.optionText}>{item.name}</Text><Text style={s.small}>{item.operational?'Integração operacional':item.adapterKey?'Adaptador pendente':'Banco cadastrado — adaptador pendente'}</Text></View>)}</CardGrid></Panel></View>:null}

    {section==='configurations'?<><View ref={registerSection('configForm')} style={[isActive('configForm')&&s.tourHighlight]}><Panel><Text style={s.heading}>{editingId?'Editar configuração':'Nova configuração bancária'}</Text>
      <Field label="Banco cadastrado" required>
        <ComboBox options={bankOptions} value={bankId} onChange={chooseProvider} placeholder="Selecione o banco" title="Banco cadastrado" searchPlaceholder="Buscar banco" emptyText="Nenhum banco encontrado."/>
      </Field>
      <FormGrid columns={{mobile:1,tablet:2,desktop:2}}>
        <TextField label="Nome da configuração" value={name} onChangeText={setName} placeholder="Ex.: Templum - Banco Inter"/>
        <TextField label="Client ID" hint="Chave da aplicação fornecida pelo banco." value={clientId} onChangeText={setClientId} placeholder="Client ID / chave da aplicação" autoCapitalize="none"/>
        <TextField label="Client Secret" hint={editingId?'Deixe vazio para manter o segredo atual.':undefined} value={clientSecret} onChangeText={setClientSecret} placeholder={editingId?'Novo Client Secret (vazio mantém o atual)':'Client Secret'} secureTextEntry autoCapitalize="none"/>
        {provider==='inter'?<TextField label="Caminho do certificado" hint="Em produção use o caminho absoluto, ex.: /data/certs/inter.crt" value={certPath} onChangeText={setCertPath} placeholder="./certs/inter.crt"/>:null}
        {provider==='inter'?<TextField label="Caminho da chave privada" hint="Em produção use o caminho absoluto, ex.: /data/certs/inter.key" value={keyPath} onChangeText={setKeyPath} placeholder="./certs/inter.key"/>:null}
        <TextField label="URL base da API" value={baseUrl} onChangeText={setBaseUrl} placeholder="https://..." autoCapitalize="none"/>
        <TextField label="Endpoint de autenticação" value={tokenPath} onChangeText={setTokenPath} placeholder="/oauth/v2/token" autoCapitalize="none"/>
        <TextField label="Escopos da API" value={scopes} onChangeText={setScopes} placeholder="boleto-cobranca.write boleto-cobranca.read" autoCapitalize="none"/>
      </FormGrid>
      {selectedProvider&&!selectedProvider.operational?<Text style={s.warning}>Esta configuração poderá ser vinculada, mas emissões ficarão bloqueadas até o adaptador de {selectedProvider.name} ser implementado.</Text>:null}
      <View style={s.actions}><AppButton title={enabled?'Ativa — desabilitar':'Desabilitada — ativar'} onPress={()=>setEnabled(v=>!v)} variant="secondary"/><AppButton title={editingId?'Salvar alterações':'Cadastrar configuração'} onPress={save} disabled={loading||!name.trim()||!bankId}/>{editingId?<AppButton title="Cancelar" onPress={reset} variant="secondary"/>:null}</View>
    </Panel></View>

    <View ref={registerSection('configList')} style={[isActive('configList')&&s.tourHighlight]}><Text style={s.section}>Configurações cadastradas</Text>{configurations.length?<CardGrid columns={{mobile:1,tablet:2,desktop:3}}>{configurations.map(item=><View key={item.id} style={s.card}><Text style={s.cardTitle}>{item.name}</Text><Text style={s.meta}>{item.bank_name||item.provider} · {item.enabled?'Ativa':'Desabilitada'}</Text><Text style={s.meta}>Vínculos: {item.condominiums.map(c=>c.purpose==='extrato'?`${c.name} (extrato)`:c.name).join(', ')||'nenhum condomínio'}</Text><View style={s.actions}><AppButton title="Editar" onPress={()=>edit(item)} variant="secondary"/><AppButton title={testingId===item.id?'Testando conexão...':'Testar conexão'} onPress={()=>test(item.id)} disabled={Boolean(testingId)||item.provider!=='inter'||!item.enabled}/></View>{testResults[item.id]?<Text style={testResults[item.id].ok?s.testSuccess:s.testError}>{testResults[item.id].message}</Text>:null}{item.provider==='inter'&&item.enabled?<View style={s.actions}><AppButton title={webhooks[item.id]?.loading?'Aguarde...':'Conferir aviso automático de pagamento'} onPress={()=>checkWebhook(item.id)} variant="secondary" disabled={Boolean(webhooks[item.id]?.loading)}/>{webhooks[item.id]?.canRegister?<AppButton title="Cadastrar aviso no Banco Inter" onPress={()=>registerWebhook(item.id)} disabled={Boolean(webhooks[item.id]?.loading)}/>:null}{webhooks[item.id]?.message?<Text style={webhooks[item.id].ok?s.testSuccess:s.testError}>{webhooks[item.id].message}</Text>:null}</View>:null}{item.provider!=='inter'?<Text style={s.warning}>Teste indisponível: o adaptador deste banco ainda não foi implementado.</Text>:null}</View>)}</CardGrid>:<EmptyState title="Nenhum banco configurado" description="Cadastre a primeira conexão bancária acima."/>}</View></>:null}

    {section==='link'?<View ref={registerSection('link')} style={[isActive('link')&&s.tourHighlight]}><Text style={s.section}>Vincular banco ao condomínio</Text><Panel><Text style={s.meta}>As opções abaixo vêm das configurações criadas em “Nova configuração bancária”.</Text>
      <Text style={s.label}>1. Finalidade</Text>
      <Text style={s.meta}>As duas vêm marcadas por padrão — é o caso mais comum: a mesma configuração bancária serve tanto para cobrança quanto para extrato. Desmarque uma delas só se o condomínio precisar de configurações bancárias diferentes por finalidade (alguns bancos exigem uma aplicação separada para cada uma).</Text>
      <CardGrid columns={{mobile:1,tablet:2,desktop:2}}>
        <Pressable onPress={()=>togglePurpose('boleto')} style={[s.option,linkPurposes.has('boleto')&&s.optionActive]}><Text style={linkPurposes.has('boleto')?s.optionTextActive:s.optionText}>{linkPurposes.has('boleto')?'☑':'☐'} Cobrança (boletos)</Text><Text style={s.small}>Usada pelo síndico para emitir e sincronizar boletos.</Text></Pressable>
        <Pressable onPress={()=>togglePurpose('extrato')} style={[s.option,linkPurposes.has('extrato')&&s.optionActive]}><Text style={linkPurposes.has('extrato')?s.optionTextActive:s.optionText}>{linkPurposes.has('extrato')?'☑':'☐'} Extrato bancário</Text><Text style={s.small}>Usada para importar saldo e movimentações na prestação de contas.</Text></Pressable>
      </CardGrid>
      <Field label="2. Condomínio" required>
        <ComboBox options={condominiumOptions} value={selectedCondominiumId} onChange={chooseCondominium} placeholder="Selecione o condomínio" title="Condomínio" searchPlaceholder="Buscar condomínio" emptyText="Nenhum condomínio encontrado."/>
      </Field>
      {configurations.length===0?<EmptyState title="Nenhuma configuração bancária" description="Acesse Configurações bancárias e cadastre uma configuração antes de realizar o vínculo."/>:<Field label="3. Configuração bancária cadastrada" required>
        <ComboBox options={configurationOptions} value={selectedConfigurationId} onChange={setSelectedConfigurationId} placeholder="Selecione a configuração" title="Configuração bancária" searchPlaceholder="Buscar configuração ou banco" emptyText="Nenhuma configuração encontrada."/>
      </Field>}
      {linkPurposes.has('boleto')?<>
      <Text style={s.label}>4. Período de busca de boletos</Text>
      <Text style={s.meta}>Define quanto do histórico do banco entra no sistema quando o síndico clicar em "Atualizar todos os boletos". Boletos arquivados no banco nunca são importados, em nenhum dos dois modos.</Text>
      <CardGrid columns={{mobile:1,tablet:2,desktop:2}}>
        <Pressable onPress={()=>setSyncMode('all')} style={[s.option,syncMode==='all'&&s.optionActive]}><Text style={syncMode==='all'?s.optionTextActive:s.optionText}>Buscar todos os boletos</Text><Text style={s.small}>Traz todo o histórico disponível no banco.</Text></Pressable>
        <Pressable onPress={()=>setSyncMode('from_period')} style={[s.option,syncMode==='from_period'&&s.optionActive]}><Text style={syncMode==='from_period'?s.optionTextActive:s.optionText}>Buscar a partir de um período</Text><Text style={s.small}>Ignora boletos anteriores ao mês informado.</Text></Pressable>
      </CardGrid></>:null}
      {linkPurposes.has('boleto')&&syncMode==='from_period'?<View><TextField label="Mês inicial da busca" value={syncStartPeriod} onChangeText={v=>setSyncStartPeriod(maskBrazilianMonth(v))} placeholder="MM/AAAA" keyboardType="number-pad"/><Text style={s.small}>A partir deste mês, os boletos emitidos no banco entram no sistema. Histórico anterior a esse mês não é buscado.</Text><Text style={s.warning}>Atenção: ao salvar, todo boleto já importado com vencimento anterior a este mês é excluído permanentemente do sistema (inclusive os já pagos), exceto boletos vinculados a um acordo de débito em andamento.</Text></View>:null}
      <AppButton title="Salvar vínculo" onPress={link} disabled={loading||!selectedCondominiumId||!selectedConfigurationId||linkPurposes.size===0||(syncMode==='from_period'&&!syncPeriodIso)}/></Panel></View>:null}
  </ScrollView>
  <FeatureTour steps={tourSteps} visible={tourOpen} onClose={closeTour} onStepChange={step=>scrollToSection(step.key)}/>
  </>;
}

const s=StyleSheet.create({container:{width:'100%',alignSelf:'center',padding:24,paddingBottom:50,backgroundColor:colors.background},headerRow:{flexDirection:'row',alignItems:'flex-start',gap:12,flexWrap:'wrap'},grow:{flex:1},tourButton:{borderWidth:1,borderColor:colors.primary,borderRadius:20,paddingHorizontal:14,paddingVertical:9,backgroundColor:colors.softBlue},tourButtonText:{color:colors.primaryDark,fontWeight:'900',fontSize:13},tourHighlight:{borderWidth:2,borderColor:colors.primary,borderRadius:16,padding:6,margin:-6},eyebrow:{color:colors.green,fontWeight:'800'},title:{fontSize:28,fontWeight:'900',color:colors.ink,marginTop:5},subtitle:{color:colors.muted,fontSize:17,lineHeight:23,marginVertical:8,marginBottom:18},heading:{fontSize:19,fontWeight:'900',color:colors.ink,marginBottom:12},section:{fontSize:20,fontWeight:'900',color:colors.ink,marginTop:24,marginBottom:10},label:{fontWeight:'800',color:colors.ink,marginBottom:8,marginTop:6},input:{minHeight:50,borderWidth:1,borderColor:colors.border,borderRadius:8,paddingHorizontal:12,backgroundColor:'#fff',marginBottom:10,color:colors.ink},options:{gap:8,marginBottom:12},option:{borderWidth:1,borderColor:colors.border,borderRadius:8,padding:11,backgroundColor:'#fff'},optionActive:{borderColor:colors.primary,backgroundColor:colors.softBlue},optionText:{fontWeight:'800',color:colors.ink},optionTextActive:{fontWeight:'900',color:colors.primaryDark},small:{fontSize:13,color:colors.muted,marginTop:3},warning:{color:colors.amber,fontWeight:'700',lineHeight:20,marginBottom:10},actions:{gap:8,marginTop:6},card:{borderWidth:1,borderColor:colors.border,borderRadius:8,backgroundColor:'#fff',padding:14,marginBottom:9},cardTitle:{fontSize:17,fontWeight:'900',color:colors.ink},meta:{color:colors.muted,marginTop:5},error:{color:colors.red,fontWeight:'700',marginBottom:10},success:{color:colors.green,fontWeight:'800',marginBottom:10},testSuccess:{color:colors.green,fontWeight:'900',marginTop:12},testError:{color:colors.red,fontWeight:'800',marginTop:12}});
