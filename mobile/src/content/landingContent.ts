// Conteúdo comercial da landing, compartilhado com a Lari (ui/ChatAssistant)
// para o chat nunca prometer algo diferente do que o site mostra.

export type Feature = { title: string; icon: string; description: string; highlight?: string };

// Só o que realmente existe no sistema hoje — nada de módulo genérico de
// template (sem assembleias, portaria ou fornecedores: isso não está
// implementado, então não entra aqui).
export const FEATURES: Feature[] = [
  { title: 'Gestão financeira', icon: '$', description: 'Receitas, despesas e saldo do condomínio, sempre atualizados e no automático.', highlight: 'Economia de tempo' },
  { title: 'Cobrança por Pix e boleto', icon: '▤', description: 'Boleto e Pix emitidos direto pelo Banco Inter, com multa, juros e detalhamento de taxas configurados uma vez.' },
  { title: 'Consumo de água, gás e energia', icon: '💧', description: 'Tarifa por condomínio e lançamento mensal de consumo por unidade, somado ao boleto da taxa condominial.', highlight: 'Transparência no consumo' },
  { title: 'Prestação de contas', icon: '◍', description: 'Relatório mensal com comprovantes anexados, claro e disponível para todos os moradores.', highlight: 'Transparência financeira' },
  { title: 'Conselho Fiscal e homologação', icon: '⚖', description: 'Síndico, subsíndico e os dois conselheiros fiscais homologam a prestação de contas, com registro de quem aprovou e as considerações de cada um — inclusive no PDF impresso.', highlight: 'Governança e transparência' },
  { title: 'Gestão de débitos', icon: '↓', description: 'Acordo, parcelamento e edição de débitos antigos para reduzir a inadimplência.', highlight: 'Redução da inadimplência' },
  { title: 'Nada consta (quitação)', icon: '✓', description: 'O morador pede a declaração pelo app, o sistema confere os débitos e o síndico emite o PDF com código verificador público.', highlight: 'Documento verificável' },
  { title: 'Avisos e comunicação', icon: '◉', description: 'Avisos com confirmação de leitura — sem se perder no grupo de WhatsApp.', highlight: 'Comunicação centralizada' },
  { title: 'Relatos e solicitações', icon: '!', description: 'Morador abre um relato, acompanha e conversa com a administração até resolver.' },
  { title: 'Unidades e moradores', icon: '▦', description: 'Blocos, unidades e moradores cadastrados uma vez, usados no sistema inteiro.' },
  { title: 'APP do Morador', icon: '📱', description: 'Aplicativo Android na Google Play (e navegador no iPhone): cada morador entra com o próprio login e só vê o que é seu.', highlight: 'Segurança das informações' },
  { title: 'Painel com indicadores', icon: '📊', description: 'Boletos emitidos, pagos e em aberto, sempre visíveis num único painel.' },
  { title: 'Enquetes', icon: '✓', description: 'Síndico e subsíndico publicam consultas e os moradores ativos respondem pelo aplicativo.' },
  { title: 'Reserva de espaços', icon: '⌑', description: 'Agenda visual, horários disponíveis, bloqueios administrativos e aprovação das solicitações.' },
  { title: 'Regimento e ocorrências', icon: '⚑', description: 'Artigos do regimento, registro de ocorrências, respostas e acompanhamento até a resolução.' },
  { title: 'Notificações de infração', icon: '⚠', description: 'Emissão, defesa, confirmação e acompanhamento das notificações do condomínio.' },
  { title: 'Cobranças adicionais', icon: '+', description: 'Cobranças extraordinárias por unidade, com parcelas e acompanhamento integrado.' },
  { title: 'Histórico de acordos', icon: '≋', description: 'Acordos e parcelamentos organizados com situação e histórico de pagamentos.' },
];

export const FEATURE_GROUPS = [
  { title: 'Financeiro e cobranças', description: 'Controle, arrecadação e transparência financeira.', items: ['Gestão financeira','Cobrança por Pix e boleto','Consumo de água, gás e energia','Prestação de contas','Conselho Fiscal e homologação','Gestão de débitos','Nada consta (quitação)','Cobranças adicionais','Histórico de acordos'] },
  { title: 'Comunicação e participação', description: 'Moradores informados e participando das decisões.', items: ['Avisos e comunicação','Relatos e solicitações','Enquetes','Regimento e ocorrências','Notificações de infração'] },
  { title: 'Operação e experiência', description: 'Rotina administrativa organizada para gestão e moradores.', items: ['Unidades e moradores','Reserva de espaços','APP do Morador','Painel com indicadores'] },
];

export const BENEFITS = [
  { title: 'Menos tarefas manuais. Mais tempo para administrar.', description: 'Cobrança, comunicados e relatórios no automático, liberando sua agenda.', icon: '⏱' },
  { title: 'Todas as informações do condomínio em um só lugar.', description: 'Financeiro, documentos, ocorrências e comunicação, sem sistemas espalhados.', icon: '🗂' },
  { title: 'Mais transparência para o síndico e mais confiança para os moradores.', description: 'Prestação de contas sempre visível e homologada por síndico, subsíndico e conselho fiscal — sem precisar pedir satisfação.', icon: '◎' },
  { title: 'Decisões mais rápidas com dados atualizados.', description: 'Indicadores em tempo real, sem esperar o fechamento do mês.', icon: '⚡' },
  { title: 'Uma gestão acessível de qualquer lugar.', description: 'Painel completo no computador e no aplicativo, onde você estiver.', icon: '🌐' },
];

// Os únicos dois perfis com permissões reais e distintas no sistema hoje
// (o papel "admin_geral" é uso interno da Lar em Dia, não um perfil vendido
// ao condomínio) — nada de "administradora", "conselheiro" ou "portaria",
// que não existem como papel no sistema.
// ---------- Segurança e LGPD ----------
// Usado pela seção "Segurança" da landing e pela Lari. Cada frase corresponde
// a algo que existe no sistema (conferido em 24/10/2026) — ao mudar o sistema,
// mude aqui também. Nada de selo, certificação ou promessa sem lastro.

export const PRIVACY_EMAIL = 'laremdia.condominio@gmail.com';

export const SECURITY_PILLARS = [
  { icon: '🔐', title: 'Senha que nem nós vemos', description: 'A senha é guardada embaralhada (hash bcrypt), nunca em texto. Depois de 5 tentativas erradas, o login daquela conta fica bloqueado por 15 minutos.' },
  { icon: '⏳', title: 'Sessão com prazo', description: 'Sem uso por 14 dias, a sessão vence; mesmo usando sempre, dura no máximo 60 dias. Trocar a senha desconecta os outros aparelhos.' },
  { icon: '📱', title: 'Dispositivos conectados', description: 'Veja em quais aparelhos sua conta está aberta, com data e IP, e desconecte qualquer um — ou todos os outros — com um toque.' },
  { icon: '👥', title: 'Cada um vê só o que é seu', description: 'Morador vê os próprios boletos e ocorrências; síndico e subsíndico, o do seu condomínio. Um condomínio nunca enxerga dados de outro.' },
  { icon: '🧾', title: 'Tudo fica registrado', description: 'Cada alteração guarda quem fez, quando, de qual aparelho e IP. Ações da gestão aparecem na auditoria, e mudanças em débitos guardam o motivo.' },
  { icon: '📁', title: 'Arquivos no Drive do condomínio', description: 'Notas, comprovantes, extratos e regimento ficam no Google Drive do próprio condomínio, que é o dono deles. Abrem pelo sistema, sem conta Google.' },
  { icon: '✋', title: 'Confirmação antes de agir', description: 'Registrar ocorrência, votar, aceitar acordo ou pedir nada consta sempre pede confirmação — nada sai com um toque sem querer.' },
  { icon: '🍪', title: 'Sem rastreamento lá dentro', description: 'Cookies de medição só no site público e só se você aceitar. Depois do login, nenhuma ferramenta de anúncio ou medição.' },
];

// Papéis da LGPD (art. 5º, VI e VII).
export const LGPD_ROLES = [
  { role: 'Condomínio = controlador', text: 'Decide quem é cadastrado e quais dados dos moradores entram no sistema — como já acontece com a ficha do morador na administração.' },
  { role: 'Lar em Dia = operador', text: 'Trata os dados dos moradores só para prestar o serviço contratado pelo condomínio, seguindo as instruções dele. Nos dados do site (pedido de proposta e perguntas à Lari), o Lar em Dia é o controlador.' },
];

export const DATA_WE_PROCESS = [
  { title: 'Identificação e contato', text: 'Nome, CPF, e-mail e telefone — para o login, as cobranças e os avisos.' },
  { title: 'Vínculo com o condomínio', text: 'Unidade, bloco e perfil (proprietário, inquilino, síndico).' },
  { title: 'Financeiro', text: 'Boletos, pagamentos, acordos e débitos da unidade.' },
  { title: 'Rotina do condomínio', text: 'Avisos, relatos, ocorrências, reservas, enquetes e documentos enviados.' },
  { title: 'Registros de acesso', text: 'Data, IP e aparelho de cada login e alteração — para segurança e para provar quem fez o quê.' },
];

// Base legal (LGPD, art. 7º) por finalidade.
export const LEGAL_BASES = [
  { purpose: 'Prestar o serviço que o condomínio contratou', basis: 'Execução de contrato (art. 7º, V)' },
  { purpose: 'Emitir e cobrar boletos e guardar o histórico financeiro', basis: 'Obrigação legal e exercício regular de direitos (art. 7º, II e VI)' },
  { purpose: 'Registrar acessos e prevenir fraude', basis: 'Legítimo interesse e Marco Civil da Internet (art. 7º, IX; Lei 12.965, art. 15)' },
  { purpose: 'Medir visitas ao site público', basis: 'Consentimento, pelo aviso de cookies (art. 7º, I)' },
];


export const RETENTION = [
  'Enquanto o condomínio usa o Lar em Dia, os dados ficam disponíveis para ele.',
  'Registros de acesso (data, IP e aparelho): 6 meses, como pede o Marco Civil da Internet.',
  'Dados financeiros podem ser guardados pelo prazo que a lei exige, mesmo depois de uma exclusão.',
];

// Direitos do titular (LGPD, art. 18).
export const DATA_RIGHTS = ['Confirmar se tratamos seus dados', 'Acessar seus dados', 'Corrigir dados errados ou desatualizados', 'Anonimizar, bloquear ou eliminar o que for desnecessário', 'Saber com quem compartilhamos', 'Levar seus dados (portabilidade)', 'Revogar um consentimento'];

export const PRIVACY_FAQ = [
  { question: 'Quem consegue ver meus dados?', answer: 'Você vê os seus. O síndico e o subsíndico do seu condomínio veem os dados dos moradores, porque administram o condomínio. Outros moradores não veem seus boletos, débitos nem ocorrências. A equipe do Lar em Dia só acessa para dar suporte, e nunca vê sua senha.' },
  { question: 'Vocês vendem ou usam meus dados para propaganda?', answer: 'Não. Os dados dos moradores são usados só para o serviço do condomínio. Nada é vendido, e dentro da plataforma não existe ferramenta de anúncio nem de medição.' },
  { question: 'Minha senha está segura?', answer: 'Sim. Ela é guardada embaralhada (hash bcrypt) — ninguém, nem a nossa equipe, consegue ler. Depois de 5 tentativas erradas, o login fica bloqueado por 15 minutos. Na primeira entrada, o sistema pede para você criar a sua própria senha.' },
  { question: 'E se alguém entrar na minha conta?', answer: 'Abra "Dispositivos conectados" no menu: lá aparecem todos os aparelhos com a sua conta aberta, com data e IP. Toque em "Sair dos outros aparelhos" e troque a senha — isso desconecta todo mundo, menos você. Cada alteração fica registrada com o aparelho que fez, e a equipe pode investigar com você.' },
  { question: 'Onde ficam os documentos e comprovantes?', answer: 'No Google Drive do próprio condomínio, que é o dono dos arquivos. O sistema abre os arquivos para quem tem permissão, sem precisar de conta Google. Nada fica guardado dentro do nosso banco de dados.' },
  { question: 'Como corrijo ou apago meus dados?', answer: `Dados do cadastro (nome, unidade, telefone) são corrigidos pelo síndico ou subsíndico. Para os demais direitos da LGPD — acesso, cópia, eliminação —, escreva para ${PRIVACY_EMAIL}. Dados financeiros podem ter guarda obrigatória por lei.` },
  { question: 'Com quem vocês compartilham meus dados?', answer: `Só com os serviços que fazem o sistema funcionar — hospedagem e banco de dados, o banco que emite os boletos e o Pix, envio de e-mails, notificações no celular e o Google Drive do próprio condomínio. Cada um recebe apenas o necessário para a sua tarefa, e nenhum usa os dados para publicidade. A lista completa pode ser pedida pelo ${PRIVACY_EMAIL}.` },
  { question: 'E se o condomínio deixar de usar o Lar em Dia?', answer: 'Os dados são do condomínio. Ele pode pedir uma cópia e, depois, a exclusão — respeitando os prazos de guarda que a lei exige para registros financeiros e de acesso. Os arquivos continuam no Google Drive do condomínio.' },
  { question: 'E se acontecer um incidente de segurança?', answer: 'A LGPD (art. 48) obriga a avisar o condomínio e, quando houver risco relevante, a Autoridade Nacional de Proteção de Dados (ANPD) e as pessoas afetadas. É o que fazemos: identificar, conter, registrar e avisar quem precisa saber.' },
];

// ---------- Contato e atendimento ----------
// Canais públicos do Lar em Dia (landing e Lari). Atendimento humano é pelo
// WhatsApp; e-mail continua para privacidade e contato formal.
export const WHATSAPP_NUMBER = '5531992156235';
export const WHATSAPP_DISPLAY = '(31) 99215-6235';
export const whatsappUrl = (message?: string) => `https://wa.me/${WHATSAPP_NUMBER}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
export const INSTAGRAM_HANDLE = '@gestaolaremdia';
export const INSTAGRAM_URL = 'https://www.instagram.com/gestaolaremdia/';

// ---------- Lari: perguntas de quem está avaliando ----------
// Só o que o sistema faz hoje (conferido no manual do síndico em 30/11/2026).
// Fidelidade, cancelamento, teste grátis e prazo de implantação NÃO têm
// resposta aqui de propósito: a Lari passa para o time (WhatsApp).
export type FaqKey = 'prestacao' | 'administradora' | 'instalar';
export const EVALUATION_FAQ: Array<{ key: FaqKey; question: string; answer: string }> = [
  { key: 'prestacao', question: 'O sistema faz a prestação de contas sozinho?', answer: 'Sozinho, não: quem monta é o síndico ou o subsíndico. Mas ele ajuda bastante: importa o PDF do extrato bancário, preenche os recebimentos a partir dos boletos e guarda a nota e o comprovante de cada despesa. Síndico, subsíndico e, se o condomínio usar, o conselho fiscal homologam, e os moradores consultam pelo app.' },
  { key: 'administradora', question: 'Substitui a administradora?', answer: 'A administradora cuida de contabilidade e jurídico. O Lar em Dia é a ferramenta do dia a dia do síndico: cobrança, avisos, prestação de contas, reservas e enquetes. Muitos condomínios usam os dois.' },
  { key: 'instalar', question: 'Preciso instalar alguma coisa?', answer: 'Não. Síndico e subsíndico fazem a gestão pelo navegador, em gestaolaremdia.com, no computador ou no celular. O morador usa o app Android da Google Play ou o navegador no iPhone.' },
];

// O que ainda não existe: a Lari responde "está na nossa lista de evolução".
export const ROADMAP_ITEMS = [
  'Convocação de assembleia e assembleia virtual dentro do sistema',
  'Previsão orçamentária',
  'App para iPhone na App Store (hoje o morador usa pelo navegador)',
];

// ---------- Lari: "como faço?" ----------
// Nomes de menu exatamente como aparecem na versão web (ResponsiveShell) e no
// manual do síndico (api/src/assets/help/sindico.html). Mudou a tela, mude aqui.
export type HowToKey = 'cobranca' | 'aviso' | 'prestacao' | 'reserva' | 'enquete' | 'relato';
export const HOW_TO_GUIDES: Array<{ key: HowToKey; title: string; steps: string[] }> = [
  { key: 'cobranca', title: 'Como envio a cobrança do mês?', steps: ['No menu, abra Financeiro → Configurar e enviar.', 'Escolha o mês de referência, selecione as pessoas e toque em "Validar competência" para ver pendências.', 'Toque em "Criar lote mensal", depois em "Confirmar seleção para o banco" e "Gerar boletos no Banco Inter".', 'Cada morador recebe o boleto com Pix em "Meus boletos", com vencimento no dia que ele escolheu (10 ou 20).'] },
  { key: 'aviso', title: 'Como publico um aviso e vejo quem leu?', steps: ['No menu, abra Comunidade → Avisos.', 'Escolha os destinatários (todo o condomínio ou uma pessoa), escreva o título e o texto.', 'Toque em "Enviar aviso".', 'No histórico de envios, veja quantos visualizaram, com data e hora de cada um.'] },
  { key: 'prestacao', title: 'Como monto a prestação de contas?', steps: ['No menu, abra Financeiro → Prestação de contas e escolha o mês.', 'Use "Importar PDF" para trazer o extrato e "Preencher dados do mês" para os recebimentos dos boletos.', 'Confira as despesas e anexe a nota fiscal e o comprovante de cada uma.', 'Síndico, subsíndico e o conselho fiscal (se ativo) homologam. Os moradores consultam pelo app.'] },
  { key: 'reserva', title: 'Como aprovo uma reserva do salão?', steps: ['No menu, abra Comunidade → Reservas.', 'Os pedidos aparecem como "Aguardando aprovação" na agenda.', 'Toque em "Aprovar" ou em "Rejeitar com justificativa".', 'O morador recebe a resposta por notificação.'] },
  { key: 'enquete', title: 'Como crio uma enquete?', steps: ['No menu, abra Comunidade → Enquetes e crie a enquete com a pergunta e as opções.', 'Defina quando ela encerra (data e hora) ou encerre manualmente depois.', 'Toque em "Publicar": os moradores recebem uma notificação.', 'Você acompanha os votos em tempo real. Os moradores veem o resultado quando a enquete encerra.'] },
  { key: 'relato', title: 'Como o morador registra um relato?', steps: ['No app, o morador abre Relatos e descreve o problema, escolhendo a categoria (reclamação, manutenção, sugestão…).', 'O síndico vê o relato em Comunidade → Relatos e responde por ali.', 'O morador é notificado a cada resposta e mudança de situação, até o relato ser resolvido.'] },
];

// ---------- Lari: gancho de cada pílula com o sistema ----------
// Uma frase no fim da resposta jurídica, ligando a regra a uma função que
// existe hoje. Chave = slug da pílula (api/src/content/pills.ts). Pílula sem
// gancho aqui simplesmente não mostra a frase.
export const PILL_HOOKS: Record<string, string> = {
  'multa-e-juros-por-atraso': 'No Lar em Dia, multa e juros são configurados uma vez e aplicados em toda cobrança.',
  'cobranca-de-inadimplentes': 'No Lar em Dia, você acompanha os débitos por unidade e registra acordos, sem expor ninguém.',
  'inadimplente-pode-votar': 'No Lar em Dia, a gestão de débitos mostra na hora quem está quite.',
  'convocacao-e-quorum-de-assembleia': 'No Lar em Dia, o edital pode ir como aviso com confirmação de leitura, e a prova fica guardada.',
  'barulho-e-condomino-antissocial': 'No Lar em Dia, ocorrências e notificações ficam registradas, com prazo de defesa para o morador.',
  'animais-no-condominio': 'No Lar em Dia, você divulga as regras de convivência em aviso e vê quem leu.',
  'prestacao-de-contas-e-deveres-do-sindico': 'No Lar em Dia, a prestação é montada no sistema, com comprovantes e homologação do conselho.',
  'rateio-das-despesas': 'No Lar em Dia, o valor de cada tipo de unidade é cadastrado uma vez e vai direto para a cobrança.',
  'como-calcular-a-taxa-condominial': 'No Lar em Dia, o valor de cada tipo de unidade é cadastrado uma vez e vai direto para a cobrança.',
  'custo-de-obras-e-rateio-extra': 'No Lar em Dia, a cobrança extra pode ser parcelada e somada ao boleto do mês.',
  'inquilino-ou-proprietario-quem-paga': 'No Lar em Dia, a cobrança e os débitos ficam organizados por unidade, com o responsável definido.',
  'fundo-de-reserva': 'No Lar em Dia, receitas e despesas aparecem na prestação de contas que os moradores consultam.',
  'impostos-e-obrigacoes-fiscais-do-condominio': 'No Lar em Dia, guias e notas ficam anexadas a cada despesa da prestação de contas.',
  'lei-do-silencio': 'No Lar em Dia, o morador registra o relato pelo app e o síndico acompanha cada caso.',
  'enquete-vale-como-assembleia': 'No Lar em Dia, a enquete ajuda a ouvir o prédio antes da assembleia.',
  'decimo-terceiro-dos-funcionarios': 'No Lar em Dia, a despesa e o comprovante entram na prestação de contas do mês.',
};

// ---------- Lari: comparação honesta ----------
// Sem citar concorrente pelo nome.
export const COMPARISON_ROWS = [
  { task: 'Cobrança', before: 'Boleto um a um e conferência manual, ou cobrança exposta no grupo', after: 'Boleto e Pix para todas as unidades de uma vez' },
  { task: 'Avisos', before: 'Papel no elevador ou mensagem perdida no grupo', after: 'Aviso com confirmação de quem leu' },
  { task: 'Prestação de contas', before: 'Comprovantes soltos em pasta ou foto de nota no grupo', after: 'Montada no sistema, com comprovantes e homologação' },
  { task: 'Reservas', before: 'Caderno na portaria e conflito de datas', after: 'Agenda com aprovação' },
  { task: 'Histórico', before: 'Depende de quem guardou, e se perde ao trocar de celular', after: 'Tudo registrado no sistema' },
];

export const PROFILES = [
  { key: 'sindicos', label: 'Síndicos e subsíndicos', icon: '🏢', bullets: ['Painel único com financeiro, comunicação e relatos dos moradores', 'Prestação de contas pronta todo mês, sem planilha, homologada por você, o subsíndico e o conselho fiscal', 'Edite, negocie ou quite débitos antigos direto pelo sistema'] },
  { key: 'moradores', label: 'Moradores', icon: '🏠', bullets: ['Acompanham os próprios boletos e o histórico de pagamentos', 'Recebem avisos com confirmação de leitura, sem grupo lotado', 'Abrem relatos e acompanham a resposta da administração'] },
];
