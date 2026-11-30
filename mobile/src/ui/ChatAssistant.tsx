import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Text, TextInput } from './text';
import { API_BASE_URL } from '../api/client';
import { useBreakpoint } from './responsive';
import { BENEFITS, COMPARISON_ROWS, EVALUATION_FAQ, FEATURE_GROUPS, HOW_TO_GUIDES, INSTAGRAM_HANDLE, INSTAGRAM_URL, LGPD_ROLES, PILL_HOOKS, PRIVACY_EMAIL, PRIVACY_FAQ, PROFILES, ROADMAP_ITEMS, SECURITY_PILLARS, WHATSAPP_DISPLAY, whatsappUrl } from '../content/landingContent';
import LariMascot from './LariMascot';
import { useCookieBannerHeight } from './CookieConsent';
import { trackEvent } from '../utils/analytics';
import { detectExtraIntent, detectLarEmDiaIntent, matchPrivacyFaq, type AboutTopic, type FaqKey, type HowToKey } from './lariIntents';

export type { AboutTopic };

// "Lari", a atendente virtual do site. Balão flutuante que abre um chat por
// cima da landing e da página de pílulas (só web). Não é IA: as respostas
// vêm da busca das Pílulas do Condomínio (GET /pills/search), sempre com a
// base legal da pílula, e o que a busca não encontra vira pergunta para a
// equipe (POST /pills/questions) — custo zero e sem risco de inventar lei.
// A própria Lari se apresenta como assistente virtual, sem fingir ser gente.
// Perguntas sobre o próprio Lar em Dia ("o que faz?", "como me ajuda?", "como
// contratar?", "vocês administram?") não vão para a busca: têm resposta fixa
// em <AboutCard>, montada com o mesmo conteúdo da landing.
// Também sem IA: "como faço?" (passo a passo com os menus reais), perguntas
// de quem avalia, o que ainda não existe ("lista de evolução"), comparação
// com planilha/WhatsApp e o que vai para o time humano (WhatsApp): desconto,
// nota fiscal, fidelidade, cancelamento, teste grátis, implantação e erros.

type PillSummary = { slug: string; title: string; category: string; summary: string };
type PillDetail = PillSummary & { sources: Array<{ label: string; url?: string }> };
type Message =
  | { id: number; from: 'bot' | 'user'; kind: 'text'; text: string }
  | { id: number; from: 'bot'; kind: 'answer'; pill: PillDetail; related: PillSummary[] }
  | { id: number; from: 'bot'; kind: 'about'; topic: AboutTopic; profile?: Profile; question?: string }
  | { id: number; from: 'bot'; kind: 'privacy'; faqIndex: number }
  | { id: number; from: 'bot'; kind: 'howto'; guide: HowToKey }
  | { id: number; from: 'bot'; kind: 'faq'; faq: FaqKey };
// Omit "distributivo": aplica o Omit em cada variante da união, senão o TS
// achata a união e perde os campos específicos de cada tipo de mensagem.
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
type NewMessage = WithoutId<Message>;

const C = { primary: '#4F46E5', violet: '#7C3AED', ink: '#0F172A', muted: '#5B6472', border: '#E4E9F3', surface: '#FFFFFF', soft: '#F3F4FE', green: '#0EA57A' };

const TOPICS = [
  { label: 'Inadimplência', query: 'cobrar condômino inadimplente' },
  { label: 'Assembleias', query: 'convocação quórum assembleia' },
  { label: 'Obras e melhorias', query: 'custo da obra rateio extra' },
  { label: 'Inquilino x proprietário', query: 'inquilino proprietário quem paga' },
  { label: 'Valor do condomínio', query: 'calcular valor taxa condominial' },
];

// Só o que a landing já promete — nada de condição comercial inventada aqui.
const HIRING_STEPS = [
  'Preencha o formulário "Receber proposta personalizada" com o número de unidades e as funcionalidades que interessam.',
  'Nossa equipe entra em contato com a proposta. O valor depende do número de unidades e das funcionalidades contratadas.',
  'Implantação simplificada: o condomínio é configurado, o síndico recebe o acesso e cada morador entra com o próprio login.',
];
const CONTACT_EMAIL = 'laremdia.condominio@gmail.com';

// Endereços públicos que a Lari informa. O app Android está na Google Play;
// para iPhone ainda não há app (a versão para a App Store está a caminho).
const LOGIN_URL = 'https://gestaolaremdia.com/login';
const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.appcond.condominio';

type Profile = (typeof PROFILES)[number]['key'];

const TOPIC_LABELS: Record<Exclude<AboutTopic, 'independence' | 'roadmap' | 'demo'>, string> = {
  features: 'O que o sistema faz',
  benefits: 'Como ele pode me ajudar',
  hiring: 'Como contratar',
  login: 'Como entrar no sistema',
  mobileApp: 'Tem aplicativo?',
  security: 'Segurança e LGPD',
  compare: 'Por que não planilha ou WhatsApp?',
  human: 'Falar com o time',
  contact: 'Contato e Instagram',
};
type LabeledTopic = keyof typeof TOPIC_LABELS;
// Menu de "Conhecer o Lar em Dia" e atalhos no fim de cada cartão.
const MENU_TOPICS: LabeledTopic[] = ['features', 'benefits', 'compare', 'security', 'hiring', 'mobileApp', 'login', 'contact'];
const FOLLOW_UPS: Record<AboutTopic, LabeledTopic[]> = {
  features: ['benefits', 'compare', 'hiring'],
  benefits: ['features', 'hiring'],
  hiring: ['features', 'security'],
  independence: ['features', 'hiring'],
  login: ['mobileApp', 'security'],
  mobileApp: ['login'],
  security: ['features', 'hiring'],
  roadmap: ['features', 'human'],
  human: ['features', 'hiring'],
  compare: ['features', 'hiring'],
  demo: [],
  contact: ['features', 'hiring'],
};

// Convite para a demonstração depois de N respostas úteis (uma vez por conversa).
const DEMO_AFTER_USEFUL_ANSWERS = 3;
const LEGAL_CLOSING = 'Essa é a regra geral. Para o seu caso, vale confirmar a convenção e, se precisar, um advogado.';
const MANAGER_MANUAL_URL = `${API_BASE_URL}/help/sindico`;
const RESIDENT_MANUAL_URL = `${API_BASE_URL}/help/morador`;
const WHATSAPP_GREETING = 'Olá! Vim pelo site do Lar em Dia.';

const isValidEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const LariAvatar = ({ size = 40 }: { size?: number }) => (
  <View style={{ width: size, height: size }}>
    <View style={[styles.avatarRing, { borderRadius: size / 2 }]}><LariMascot size={size - 4} /></View>
    <View style={[styles.onlineDot, { width: size * 0.26, height: size * 0.26, borderRadius: size * 0.13 }]} />
  </View>
);

const TypingDots = () => {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(progress, { toValue: 3, duration: 900, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [progress]);
  return (
    <View style={[styles.bubble, styles.bubbleBot, styles.typing]}>
      {[0, 1, 2].map((index) => (
        <Animated.View key={index} style={[styles.typingDot, { opacity: progress.interpolate({ inputRange: [0, index, index + 0.5, index + 1, 3], outputRange: [0.3, 0.3, 1, 0.3, 0.3], extrapolate: 'clamp' }) }]} />
      ))}
    </View>
  );
};

const IndependenceNote = () => (
  <View style={styles.independence}>
    <Text style={styles.independenceText}>O Lar em Dia <Text style={styles.bold}>não é uma administradora</Text> e não faz a gestão do seu condomínio. Nós oferecemos a plataforma para que o <Text style={styles.bold}>síndico e o subsíndico</Text> façam a gestão com <Text style={styles.bold}>independência</Text>, sem depender de terceiros.</Text>
  </View>
);

// Perguntas frequentes de privacidade em botões (cartão de segurança e
// respostas individuais), para a pessoa seguir sem precisar digitar.
const PrivacyQuestionChips = ({ exclude, onAsk, limit }: { exclude?: number; onAsk: (index: number) => void; limit?: number }) => (
  <View style={styles.salesActions}>
    {PRIVACY_FAQ.map((item, index) => ({ item, index })).filter(({ index }) => index !== exclude).slice(0, limit ?? PRIVACY_FAQ.length).map(({ item, index }) => (
      <Pressable key={item.question} onPress={() => onAsk(index)} style={styles.chip}><Text style={styles.chipText}>{item.question}</Text></Pressable>
    ))}
  </View>
);

const PrivacyContactActions = ({ onOpenPrivacy }: { onOpenPrivacy?: () => void }) => (
  <View style={styles.salesActions}>
    {onOpenPrivacy ? <Pressable onPress={onOpenPrivacy} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>Ler a Política de Privacidade</Text></Pressable> : null}
    <Pressable onPress={() => Linking.openURL(`mailto:${PRIVACY_EMAIL}?subject=${encodeURIComponent('Privacidade e dados pessoais (LGPD)')}`)} style={styles.chip}><Text style={styles.chipText}>Falar com o canal de privacidade</Text></Pressable>
  </View>
);

// Resposta a uma pergunta de privacidade (PRIVACY_FAQ), com o mesmo texto da landing.
const PrivacyAnswerCard = ({ faqIndex, onAsk, onOpenPrivacy }: { faqIndex: number; onAsk: (index: number) => void; onOpenPrivacy?: () => void }) => {
  const item = PRIVACY_FAQ[faqIndex];
  return (
    <View style={[styles.bubble, styles.bubbleBot, styles.answer]}>
      <Text style={styles.answerCategory}>SEGURANÇA E LGPD</Text>
      <Text style={styles.answerTitle}>{item.question}</Text>
      <Text style={styles.answerText}>{item.answer}</Text>
      <PrivacyContactActions onOpenPrivacy={onOpenPrivacy} />
      <Text style={styles.followUpLabel}>Outras dúvidas sobre seus dados:</Text>
      <PrivacyQuestionChips exclude={faqIndex} onAsk={onAsk} limit={3} />
    </View>
  );
};

const WhatsAppChip = ({ label = 'Chamar no WhatsApp', message, strong = true }: { label?: string; message?: string; strong?: boolean }) => (
  <Pressable onPress={() => { trackEvent('lari_whatsapp'); Linking.openURL(whatsappUrl(message || WHATSAPP_GREETING)); }} style={[styles.chip, strong && styles.chipWhatsApp]}>
    <Text style={[styles.chipText, strong && styles.chipStrongText]}>{label}</Text>
  </Pressable>
);

// Passo a passo de uma tarefa do sistema, com os nomes reais dos menus.
const HowToCard = ({ guide, onAsk }: { guide: HowToKey; onAsk: (guide: HowToKey) => void }) => {
  const item = HOW_TO_GUIDES.find((entry) => entry.key === guide) || HOW_TO_GUIDES[0];
  const manualUrl = item.key === 'relato' ? RESIDENT_MANUAL_URL : MANAGER_MANUAL_URL;
  return (
    <View style={[styles.bubble, styles.bubbleBot, styles.answer]}>
      <Text style={styles.answerCategory}>COMO USAR O LAR EM DIA</Text>
      <Text style={styles.answerTitle}>{item.title}</Text>
      {item.steps.map((step, index) => (
        <View key={step} style={[styles.stepRow, index === 0 && { marginTop: 8 }]}>
          <View style={styles.stepNumber}><Text style={styles.stepNumberText}>{index + 1}</Text></View>
          <Text style={styles.stepText}>{step}</Text>
        </View>
      ))}
      {item.key !== 'relato' ? <Text style={styles.answerText}>A gestão é feita pela versão web, em gestaolaremdia.com, no computador ou no celular.</Text> : null}
      <View style={styles.salesActions}>
        <Pressable onPress={() => Linking.openURL(manualUrl)} style={styles.chip}><Text style={styles.chipText}>Abrir o manual completo</Text></Pressable>
        <WhatsAppChip label="Não resolveu? Falar com o suporte" message={`${WHATSAPP_GREETING} Preciso de ajuda: ${item.title}`} strong={false} />
      </View>
      <Text style={styles.followUpLabel}>Outras dúvidas de uso:</Text>
      <View style={styles.salesActions}>
        {HOW_TO_GUIDES.filter((entry) => entry.key !== item.key).slice(0, 3).map((entry) => (
          <Pressable key={entry.key} onPress={() => onAsk(entry.key)} style={styles.chip}><Text style={styles.chipText}>{entry.title}</Text></Pressable>
        ))}
      </View>
    </View>
  );
};

// Pergunta de quem está avaliando (ex.: "faz a prestação de contas sozinho?").
const FaqCard = ({ faq, onFollowUp }: { faq: FaqKey; onFollowUp: (topic: LabeledTopic) => void }) => {
  const item = EVALUATION_FAQ.find((entry) => entry.key === faq) || EVALUATION_FAQ[0];
  return (
    <View style={[styles.bubble, styles.bubbleBot, styles.answer]}>
      <Text style={styles.answerCategory}>SOBRE O LAR EM DIA</Text>
      <Text style={styles.answerTitle}>{item.question}</Text>
      <Text style={styles.answerText}>{item.answer}</Text>
      <Text style={styles.followUpLabel}>Quer saber mais?</Text>
      <View style={styles.salesActions}>
        {(['features', 'hiring'] as LabeledTopic[]).map((key) => <Pressable key={key} onPress={() => onFollowUp(key)} style={styles.chip}><Text style={styles.chipText}>{TOPIC_LABELS[key]}</Text></Pressable>)}
      </View>
    </View>
  );
};

// Respostas fixas sobre o próprio Lar em Dia. Cada cartão termina com atalhos
// para os outros temas, para a conversa seguir sem a pessoa precisar digitar.
const AboutCard = ({ topic, profile, question, onFollowUp, onRequestProposal, onOpenLogin, onAskPrivacy, onOpenPrivacy }: { topic: AboutTopic; profile?: Profile; question?: string; onFollowUp: (topic: LabeledTopic) => void; onRequestProposal?: () => void; onOpenLogin: () => void; onAskPrivacy: (index: number) => void; onOpenPrivacy?: () => void }) => {
  const followUps = FOLLOW_UPS[topic];
  const profileContent = PROFILES.find((item) => item.key === profile);
  const isManager = profile !== 'moradores';
  return (
    <View style={[styles.bubble, styles.bubbleBot, styles.answer]}>
      <Text style={styles.answerCategory}>{topic === 'security' ? 'SEGURANÇA E LGPD' : topic === 'human' ? 'ATENDIMENTO' : 'SOBRE O LAR EM DIA'}</Text>

      {topic === 'human' ? (
        <>
          <Text style={styles.answerTitle}>Essa eu deixo com o nosso time</Text>
          <Text style={styles.answerText}>Para condições comerciais, contrato, fidelidade, teste, implantação ou algum problema no sistema, quem responde é o time do Lar em Dia, direto com quem desenvolve o sistema. É só chamar no WhatsApp {WHATSAPP_DISPLAY}.</Text>
          <View style={styles.salesActions}>
            <WhatsAppChip message={question ? `${WHATSAPP_GREETING} ${question}` : undefined} />
            <Pressable onPress={() => Linking.openURL(`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Contato pelo site do Lar em Dia')}`)} style={styles.chip}><Text style={styles.chipText}>Prefiro e-mail</Text></Pressable>
          </View>
        </>
      ) : null}

      {topic === 'contact' ? (
        <>
          <Text style={styles.answerTitle}>Fale com o Lar em Dia</Text>
          <Text style={styles.answerText}>Tem, sim! Estamos no Instagram <Text style={styles.bold}>{INSTAGRAM_HANDLE}</Text>, com dicas de gestão do condomínio. Para falar com o time, é pelo WhatsApp <Text style={styles.bold}>{WHATSAPP_DISPLAY}</Text> ou pelo e-mail {CONTACT_EMAIL}.</Text>
          <View style={styles.salesActions}>
            <Pressable onPress={() => { trackEvent('lari_instagram'); Linking.openURL(INSTAGRAM_URL); }} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>Abrir o Instagram</Text></Pressable>
            <WhatsAppChip />
            <Pressable onPress={() => Linking.openURL(`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Contato pelo site do Lar em Dia')}`)} style={styles.chip}><Text style={styles.chipText}>Mandar e-mail</Text></Pressable>
          </View>
        </>
      ) : null}

      {topic === 'roadmap' ? (
        <>
          <Text style={styles.answerTitle}>Isso ainda não tem no Lar em Dia</Text>
          <Text style={styles.answerText}>Mas está na nossa lista de evolução, junto com:</Text>
          {ROADMAP_ITEMS.map((item) => (
            <View key={item} style={styles.stepRow}><Text style={styles.roadmapDot}>•</Text><Text style={styles.stepText}>{item}</Text></View>
          ))}
          <Text style={styles.answerText}>Quer que a gente anote seu interesse? Chame o time no WhatsApp.</Text>
          <View style={styles.salesActions}>
            <WhatsAppChip label="Anotar meu interesse" message={question ? `${WHATSAPP_GREETING} Tenho interesse em: ${question}` : undefined} />
          </View>
        </>
      ) : null}

      {topic === 'compare' ? (
        <>
          <Text style={styles.answerTitle}>Planilha, grupo de WhatsApp ou Lar em Dia?</Text>
          {COMPARISON_ROWS.map((row) => (
            <View key={row.task} style={styles.compareRow}>
              <Text style={styles.featureGroupTitle}>{row.task}</Text>
              <Text style={styles.compareBefore}>Hoje: {row.before}</Text>
              <Text style={styles.compareAfter}>✓ {row.after}</Text>
            </View>
          ))}
        </>
      ) : null}

      {topic === 'demo' ? (
        <>
          <Text style={styles.answerTitle}>Quer ver isso funcionando no seu condomínio?</Text>
          <Text style={styles.answerText}>O time mostra o Lar em Dia com o seu caso e indica o melhor formato para o seu prédio.</Text>
          <View style={styles.salesActions}>
            {onRequestProposal ? <Pressable onPress={onRequestProposal} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>Pedir proposta</Text></Pressable> : null}
            <WhatsAppChip label="Falar no WhatsApp" message={`${WHATSAPP_GREETING} Quero ver uma demonstração.`} strong={!onRequestProposal} />
          </View>
          <Text style={styles.answerText}>Sem pressa? Acompanhe a gente no Instagram {INSTAGRAM_HANDLE}: sempre tem dica de gestão por lá.</Text>
          <View style={styles.salesActions}>
            <Pressable onPress={() => { trackEvent('lari_instagram'); Linking.openURL(INSTAGRAM_URL); }} style={styles.chip}><Text style={styles.chipText}>Abrir o Instagram</Text></Pressable>
          </View>
        </>
      ) : null}

      {topic === 'features' ? (
        <>
          <Text style={styles.answerTitle}>O que o Lar em Dia faz</Text>
          <Text style={styles.answerText}>É uma plataforma completa de gestão condominial, no computador e no celular. Ela reúne:</Text>
          {FEATURE_GROUPS.map((group) => (
            <View key={group.title} style={styles.featureGroup}>
              <Text style={styles.featureGroupTitle}>{group.title}</Text>
              <Text style={styles.featureGroupItems}>{group.items.join(' · ')}</Text>
            </View>
          ))}
          <IndependenceNote />
        </>
      ) : null}

      {topic === 'benefits' ? (
        <>
          <Text style={styles.answerTitle}>Como o Lar em Dia ajuda {isManager ? 'síndicos e subsíndicos' : 'moradores'}</Text>
          {(profileContent?.bullets || []).map((bullet) => (
            <View key={bullet} style={styles.stepRow}><Text style={styles.check}>✓</Text><Text style={styles.stepText}>{bullet}</Text></View>
          ))}
          {isManager ? (
            <>
              {BENEFITS.slice(0, 4).map((benefit) => (
                <View key={benefit.title} style={styles.stepRow}><Text style={styles.check}>✓</Text><Text style={styles.stepText}>{benefit.title}</Text></View>
              ))}
              <IndependenceNote />
            </>
          ) : (
            <Text style={styles.answerText}>Quem contrata o Lar em Dia é o condomínio. Se você gostou, mostre para o seu síndico. 😉</Text>
          )}
        </>
      ) : null}

      {topic === 'hiring' ? (
        <>
          <Text style={styles.answerTitle}>Como contratar o Lar em Dia</Text>
          <IndependenceNote />
          {HIRING_STEPS.map((step, index) => (
            <View key={step} style={styles.stepRow}>
              <View style={styles.stepNumber}><Text style={styles.stepNumberText}>{index + 1}</Text></View>
              <Text style={styles.stepText}>{step}</Text>
            </View>
          ))}
          <Text style={styles.answerText}>E, se precisar, o suporte é direto com quem desenvolve o sistema.</Text>
          <View style={styles.salesActions}>
            {onRequestProposal ? <Pressable onPress={onRequestProposal} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>Pedir proposta</Text></Pressable> : null}
            <WhatsAppChip label="Falar no WhatsApp" message={`${WHATSAPP_GREETING} Quero conhecer o Lar em Dia.`} strong={!onRequestProposal} />
            <Pressable onPress={() => Linking.openURL(`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Quero conhecer o Lar em Dia')}`)} style={styles.chip}><Text style={styles.chipText}>Falar por e-mail</Text></Pressable>
          </View>
        </>
      ) : null}

      {topic === 'independence' ? (
        <>
          <Text style={styles.answerTitle}>Quem faz a gestão do condomínio?</Text>
          <IndependenceNote />
          <Text style={styles.answerText}>As decisões continuam com vocês. O Lar em Dia entrega as ferramentas (cobrança, prestação de contas, comunicação, ocorrências e reservas) e o suporte direto com quem desenvolve o sistema.</Text>
          <Text style={styles.answerText}>{EVALUATION_FAQ.find((entry) => entry.key === 'administradora')?.answer}</Text>
        </>
      ) : null}

      {topic === 'login' ? (
        <>
          <Text style={styles.answerTitle}>Como entrar no Lar em Dia</Text>
          {[
            `Acesse a página de login: ${LOGIN_URL.replace('https://', '')}`,
            'Digite seu usuário, CPF (com ou sem pontos) ou e-mail cadastrado, e a sua senha.',
            'Esqueceu a senha? Toque em "Esqueci minha senha" na própria tela de login.',
          ].map((step, index) => (
            <View key={step} style={styles.stepRow}>
              <View style={styles.stepNumber}><Text style={styles.stepNumberText}>{index + 1}</Text></View>
              <Text style={styles.stepText}>{step}</Text>
            </View>
          ))}
          <Text style={styles.answerText}>Ainda não tem acesso? O cadastro é feito pelo síndico ou subsíndico do seu condomínio, e você recebe o usuário e a senha por e-mail. O mesmo acesso vale no site e no aplicativo Android.</Text>
          <View style={styles.salesActions}>
            <Pressable onPress={onOpenLogin} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>Ir para o login</Text></Pressable>
          </View>
        </>
      ) : null}

      {topic === 'mobileApp' ? (
        <>
          <Text style={styles.answerTitle}>Tem aplicativo para celular?</Text>
          <Text style={styles.answerText}>Tem, sim! 📱 O app do Lar em Dia já está na <Text style={styles.bold}>Google Play, para Android</Text>. Você entra com o mesmo usuário e senha do site.</Text>
          <Text style={styles.answerText}>Para <Text style={styles.bold}>iPhone</Text>, a versão para a App Store está a caminho e chega em breve. Enquanto isso, dá para usar tudo pelo navegador do celular, em {LOGIN_URL.replace('https://', '')}.</Text>
          <Text style={styles.answerText}>Síndico e subsíndico fazem a gestão pelo navegador, no computador ou no celular: não precisa instalar nada.</Text>
          <View style={styles.salesActions}>
            <Pressable onPress={() => Linking.openURL(PLAY_STORE_URL)} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>Baixar na Google Play</Text></Pressable>
            <Pressable onPress={onOpenLogin} style={styles.chip}><Text style={styles.chipText}>Entrar pelo navegador</Text></Pressable>
          </View>
        </>
      ) : null}

      {topic === 'security' ? (
        <>
          <Text style={styles.answerTitle}>Seus dados protegidos — e como tratamos cada um</Text>
          <Text style={styles.answerText}>Sem promessa vaga: isto é o que o sistema faz hoje.</Text>
          {SECURITY_PILLARS.slice(0, 6).map((pillar) => (
            <View key={pillar.title} style={styles.stepRow}><Text style={styles.check}>✓</Text><Text style={styles.stepText}><Text style={styles.bold}>{pillar.title}.</Text> {pillar.description}</Text></View>
          ))}
          <View style={styles.independence}>
            <Text style={styles.independenceText}><Text style={styles.bold}>LGPD:</Text> {LGPD_ROLES.map((item) => `${item.role} — ${item.text}`).join(' ')}</Text>
          </View>
          <Text style={styles.followUpLabel}>Perguntas que as pessoas mais fazem:</Text>
          <PrivacyQuestionChips onAsk={onAskPrivacy} />
          <PrivacyContactActions onOpenPrivacy={onOpenPrivacy} />
        </>
      ) : null}

      <Text style={styles.followUpLabel}>Quer saber mais?</Text>
      <View style={styles.salesActions}>
        {followUps.map((key) => <Pressable key={key} onPress={() => onFollowUp(key)} style={styles.chip}><Text style={styles.chipText}>{TOPIC_LABELS[key]}</Text></Pressable>)}
      </View>
    </View>
  );
};

// `securityRequest`: a landing muda esse número (botão "Perguntar à Lari" da
// seção de segurança) para abrir o chat já no assunto Segurança e LGPD.
export default function ChatAssistant({ onOpenPill, onRequestProposal, onOpenLogin, onOpenPrivacy, securityRequest }: { onOpenPill: (slug: string) => void; onRequestProposal?: () => void; onOpenLogin?: () => void; onOpenPrivacy?: () => void; securityRequest?: number }) {
  const { isDesktop, isTablet } = useBreakpoint();
  // No celular o aviso de cookies ocupa a largura toda: o balão (e o chat
  // aberto) sobem acima dele, senão o aviso cobriria o botão e o campo de texto.
  const cookieBannerHeight = useCookieBannerHeight();
  const [open, setOpen] = useState(false);
  const [teaser, setTeaser] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [typing, setTyping] = useState(false);
  const [input, setInput] = useState('');
  // Pergunta sem resposta aguardando o e-mail (opcional) antes de ir para a equipe.
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  // Quais botões aparecem abaixo da conversa: os assuntos de sempre, o menu
  // "Conhecer o Lar em Dia" ou a escolha de perfil antes de "como me ajuda".
  const [chipMode, setChipMode] = useState<'default' | 'about' | 'profile' | 'howto'>('default');
  const nextId = useRef(1);
  // Respostas úteis já dadas e se a demonstração já foi oferecida nesta conversa.
  const usefulAnswers = useRef(0);
  const demoOffered = useRef(false);
  const scrollRef = useRef<ScrollView>(null);
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const timer = setTimeout(() => setTeaser(true), 5000);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 1400, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 0, useNativeDriver: true }),
    ]));
    loop.start();
    return () => { clearTimeout(timer); loop.stop(); };
  }, [pulse]);

  const push = (message: NewMessage) => setMessages((current) => [...current, { ...message, id: nextId.current++ } as Message]);
  const botSays = async (text: string, delay = 650) => {
    setTyping(true);
    await wait(delay);
    setTyping(false);
    push({ from: 'bot', kind: 'text', text });
  };

  const openChat = async () => {
    setOpen(true);
    trackEvent('lari_open');
    setTeaser(false);
    if (messages.length) return;
    await botSays('Oi! Eu sou a Lari, a assistente virtual do Lar em Dia. 🏠', 500);
    await botSays('Posso te ajudar com o sistema (o que ele faz, como usar, como contratar) ou com dúvidas de gestão do condomínio, sempre mostrando a lei de onde tirei a resposta.');
    await botSays('Escreva sua pergunta ou escolha um assunto abaixo.', 400);
  };

  // Depois de algumas respostas úteis, oferece a demonstração (uma vez só).
  const countUseful = async () => {
    usefulAnswers.current += 1;
    if (demoOffered.current || usefulAnswers.current < DEMO_AFTER_USEFUL_ANSWERS) return;
    demoOffered.current = true;
    trackEvent('lari_demo_offer');
    await wait(1200);
    push({ from: 'bot', kind: 'about', topic: 'demo' });
  };

  const showHowTo = async (guide: HowToKey, typed?: string) => {
    setChipMode('default');
    push({ from: 'user', kind: 'text', text: typed || HOW_TO_GUIDES.find((entry) => entry.key === guide)?.title || '' });
    trackEvent('lari_question', { answer_type: 'como_usar', topic: guide });
    setTyping(true);
    await wait(650);
    setTyping(false);
    push({ from: 'bot', kind: 'howto', guide });
    await countUseful();
  };

  const showHowToMenu = async () => {
    push({ from: 'user', kind: 'text', text: 'Como usar o sistema' });
    await botSays('Claro! Com o que você precisa de ajuda?', 500);
    setChipMode('howto');
  };

  const showFaq = async (faq: FaqKey, typed: string) => {
    setChipMode('default');
    push({ from: 'user', kind: 'text', text: typed });
    trackEvent('lari_question', { answer_type: 'avaliacao', topic: faq });
    setTyping(true);
    await wait(650);
    setTyping(false);
    push({ from: 'bot', kind: 'faq', faq });
    await countUseful();
  };

  // Resposta a uma das perguntas frequentes de privacidade (botão ou texto livre).
  const askPrivacy = async (faqIndex: number, typed?: string) => {
    setChipMode('default');
    push({ from: 'user', kind: 'text', text: typed || PRIVACY_FAQ[faqIndex].question });
    trackEvent('lari_question', { answer_type: 'privacidade', topic: `faq_${faqIndex}` });
    setTyping(true);
    await wait(650);
    setTyping(false);
    push({ from: 'bot', kind: 'privacy', faqIndex });
    await countUseful();
  };

  // Aberto pela landing ("Perguntar à Lari" na seção de segurança).
  useEffect(() => {
    if (!securityRequest) return;
    setOpen(true);
    setTeaser(false);
    trackEvent('lari_open', { origin: 'seguranca' });
    void (async () => {
      if (!messages.length) await botSays('Oi! Eu sou a Lari, assistente virtual do Lar em Dia. 👋', 400);
      await explainAbout('Quero saber sobre segurança e LGPD', 'security');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [securityRequest]);

  const sendQuestionToTeam = async (question: string, email: string) => {
    setTyping(true);
    try {
      const response = await fetch(`${API_BASE_URL}/pills/questions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question, email }) });
      const data = await response.json().catch(() => null);
      setTyping(false);
      if (!response.ok) { await botSays(data?.message || 'Não consegui registrar sua pergunta agora. Tente de novo em alguns minutos.', 200); return; }
      setPendingQuestion(null);
      trackEvent('pill_question_sent', { origin: 'lari', with_email: email ? 'sim' : 'nao' });
      await botSays(email ? 'Pronto! Sua pergunta foi para a nossa equipe, e eu aviso por e-mail quando a resposta virar uma pílula. 💜' : 'Pronto! Sua pergunta foi para a nossa equipe e pode virar uma nova pílula em breve. 💜', 200);
    } catch {
      setTyping(false);
      await botSays('Não consegui registrar sua pergunta agora. Verifique sua conexão e tente de novo.', 200);
    }
  };

  const explainAbout = async (question: string, topic: AboutTopic) => {
    push({ from: 'user', kind: 'text', text: question });
    trackEvent('lari_question', { answer_type: topic === 'human' ? 'atendimento_humano' : topic === 'roadmap' ? 'lista_de_evolucao' : 'sobre_o_lar_em_dia', topic });
    setChipMode('default');
    if (topic === 'benefits') {
      await botSays('Para eu mostrar o que muda para você: você é síndico(a)/subsíndico(a) ou morador(a)?', 600);
      setChipMode('profile');
      return;
    }
    setTyping(true);
    await wait(700);
    setTyping(false);
    // A pergunta digitada vai junto para o WhatsApp (atendimento e lista de evolução).
    const typed = topic === 'human' || topic === 'roadmap' ? question : undefined;
    push({ from: 'bot', kind: 'about', topic, question: typed });
    // Ir para o time não conta como resposta útil, senão o convite viria logo depois.
    if (topic !== 'human') await countUseful();
  };

  const chooseProfile = async (profile: Profile) => {
    push({ from: 'user', kind: 'text', text: PROFILES.find((item) => item.key === profile)?.label || '' });
    setChipMode('default');
    setTyping(true);
    await wait(600);
    setTyping(false);
    push({ from: 'bot', kind: 'about', topic: 'benefits', profile });
    await countUseful();
  };

  const showAboutMenu = async () => {
    push({ from: 'user', kind: 'text', text: 'Quero conhecer o Lar em Dia' });
    await botSays('Claro! O que você quer saber?', 500);
    setChipMode('about');
  };

  const ask = async (question: string) => {
    setChipMode('default');
    const extra = detectExtraIntent(question);
    if (extra?.type === 'contact') { await explainAbout(question, 'contact'); return; }
    if (extra?.type === 'human') { await explainAbout(question, 'human'); return; }
    if (extra?.type === 'howto') { await showHowTo(extra.guide, question); return; }
    if (extra?.type === 'faq') { await showFaq(extra.faq, question); return; }
    if (extra?.type === 'roadmap') { await explainAbout(question, 'roadmap'); return; }
    if (extra?.type === 'compare') { await explainAbout(question, 'compare'); return; }
    const topic = detectLarEmDiaIntent(question);
    if (topic === 'security') {
      // Pergunta específica ("vocês vendem meus dados?") vai direto à resposta.
      const faqIndex = matchPrivacyFaq(question);
      if (faqIndex !== null) { await askPrivacy(faqIndex, question); return; }
    }
    if (topic) { await explainAbout(question, topic); return; }
    push({ from: 'user', kind: 'text', text: question });
    setTyping(true);
    try {
      const [searchResponse] = await Promise.all([fetch(`${API_BASE_URL}/pills/search?q=${encodeURIComponent(question)}`), wait(700)]);
      const results: PillSummary[] = searchResponse.ok ? (await searchResponse.json()).pills : [];
      if (!results.length) {
        setTyping(false);
        if (question.trim().length < 10) { await botSays('Não achei nada sobre isso. Pode me contar a dúvida com um pouco mais de detalhe?', 200); return; }
        setPendingQuestion(question);
        trackEvent('lari_question', { answer_type: 'sem_resposta', topic: 'sem_resposta' });
        await botSays('Ainda não tenho uma resposta com base legal para essa dúvida. 🤔', 200);
        await botSays('Posso enviar sua pergunta para a nossa equipe. Se quiser ser avisado(a) da resposta, digite seu e-mail abaixo, ou toque em "Enviar sem e-mail". Se preferir, fale direto com o time no WhatsApp.', 500);
        return;
      }
      const detailResponse = await fetch(`${API_BASE_URL}/pills/${encodeURIComponent(results[0].slug)}`);
      const pill: PillDetail = detailResponse.ok ? (await detailResponse.json()).pill : { ...results[0], sources: [] };
      setTyping(false);
      push({ from: 'bot', kind: 'answer', pill, related: results.slice(1, 3) });
      trackEvent('lari_question', { answer_type: 'pilula', topic: pill.slug });
      await countUseful();
    } catch {
      setTyping(false);
      await botSays('Tive um problema para buscar agora. Tente de novo em instantes.', 200);
    }
  };

  const submit = () => {
    const text = input.trim();
    if (!text || typing) return;
    setInput('');
    if (pendingQuestion) {
      // Sem "@" não é uma tentativa de e-mail: a pessoa mudou de assunto
      // ("tem Instagram?"). Larga a pergunta pendente e responde a nova.
      if (!text.includes('@')) {
        setPendingQuestion(null);
        ask(text);
        return;
      }
      push({ from: 'user', kind: 'text', text });
      if (!isValidEmail(text.toLowerCase())) { botSays('Esse e-mail não parece válido. Confira, ou toque em "Enviar sem e-mail".', 300); return; }
      sendQuestionToTeam(pendingQuestion, text.toLowerCase());
      return;
    }
    ask(text);
  };

  // Resposta com pílula (ou o cartão de contratação) é longa: rolar até o fim esconderia o título.
  // Nesse caso quem rola é o onLayout da própria resposta (até o topo dela).
  const lastMessage = messages[messages.length - 1];
  useEffect(() => {
    if (!open || ((lastMessage?.kind === 'answer' || lastMessage?.kind === 'about' || lastMessage?.kind === 'privacy' || lastMessage?.kind === 'howto' || lastMessage?.kind === 'faq') && !typing)) return;
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 50);
  }, [messages, typing, open]);

  const panelStyle = isDesktop || isTablet ? styles.panelWide : styles.panelPhone;
  const launcherOffset = !isDesktop && !isTablet ? cookieBannerHeight : 0;
  const pulseScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.6] });
  const pulseOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] });

  return (
    <View pointerEvents="box-none" style={[styles.layer, launcherOffset ? { paddingBottom: 16 + launcherOffset } : null]}>
      {open ? (
        <View style={[styles.panel, panelStyle]}>
          <LinearGradient colors={[C.primary, C.violet]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.header}>
            <LariAvatar size={38} />
            <View style={{ flex: 1 }}>
              <Text style={styles.headerName}>Lari · Lar em Dia</Text>
              <Text style={styles.headerStatus}>Assistente virtual · responde com base na lei</Text>
            </View>
            <Pressable onPress={() => setOpen(false)} hitSlop={10} style={styles.close}><Text style={styles.closeText}>✕</Text></Pressable>
          </LinearGradient>

          <ScrollView ref={scrollRef} style={styles.body} contentContainerStyle={styles.bodyContent}>
            {messages.map((message) => {
              if (message.kind === 'about') {
                return (
                  <View key={message.id} style={styles.botRow} onLayout={(event) => { if (message.id === lastMessage?.id) scrollRef.current?.scrollTo({ y: Math.max(event.nativeEvent.layout.y - 8, 0), animated: true }); }}>
                    <AboutCard topic={message.topic} profile={message.profile} question={message.question} onFollowUp={(topic) => explainAbout(TOPIC_LABELS[topic], topic)} onOpenLogin={() => { setOpen(false); if (onOpenLogin) onOpenLogin(); else Linking.openURL(LOGIN_URL); }} onRequestProposal={onRequestProposal ? () => { setOpen(false); onRequestProposal(); } : undefined} onAskPrivacy={(index) => askPrivacy(index)} onOpenPrivacy={onOpenPrivacy ? () => { setOpen(false); onOpenPrivacy(); } : undefined} />
                  </View>
                );
              }
              if (message.kind === 'howto') {
                return (
                  <View key={message.id} style={styles.botRow} onLayout={(event) => { if (message.id === lastMessage?.id) scrollRef.current?.scrollTo({ y: Math.max(event.nativeEvent.layout.y - 8, 0), animated: true }); }}>
                    <HowToCard guide={message.guide} onAsk={(guide) => showHowTo(guide)} />
                  </View>
                );
              }
              if (message.kind === 'faq') {
                return (
                  <View key={message.id} style={styles.botRow} onLayout={(event) => { if (message.id === lastMessage?.id) scrollRef.current?.scrollTo({ y: Math.max(event.nativeEvent.layout.y - 8, 0), animated: true }); }}>
                    <FaqCard faq={message.faq} onFollowUp={(topic) => explainAbout(TOPIC_LABELS[topic], topic)} />
                  </View>
                );
              }
              if (message.kind === 'privacy') {
                return (
                  <View key={message.id} style={styles.botRow} onLayout={(event) => { if (message.id === lastMessage?.id) scrollRef.current?.scrollTo({ y: Math.max(event.nativeEvent.layout.y - 8, 0), animated: true }); }}>
                    <PrivacyAnswerCard faqIndex={message.faqIndex} onAsk={(index) => askPrivacy(index)} onOpenPrivacy={onOpenPrivacy ? () => { setOpen(false); onOpenPrivacy(); } : undefined} />
                  </View>
                );
              }
              if (message.kind === 'answer') {
                const { pill, related } = message;
                return (
                  <View key={message.id} style={styles.botRow} onLayout={(event) => { if (message.id === lastMessage?.id) scrollRef.current?.scrollTo({ y: Math.max(event.nativeEvent.layout.y - 8, 0), animated: true }); }}>
                    <View style={[styles.bubble, styles.bubbleBot, styles.answer]}>
                      <Text style={styles.answerCategory}>{pill.category.toUpperCase()}</Text>
                      <Text style={styles.answerTitle}>{pill.title}</Text>
                      <Text style={styles.answerText}>{pill.summary}</Text>
                      {pill.sources.length ? (
                        <View style={styles.answerSources}>
                          <Text style={styles.answerSourcesLabel}>📚 Base legal</Text>
                          {pill.sources.map((source) => <Text key={source.label} style={styles.answerSource}>• {source.label}</Text>)}
                        </View>
                      ) : null}
                      <Text style={styles.answerClosing}>{LEGAL_CLOSING}</Text>
                      {PILL_HOOKS[pill.slug] ? <Text style={styles.answerHook}>{PILL_HOOKS[pill.slug]}</Text> : null}
                      <Pressable onPress={() => onOpenPill(pill.slug)}><Text style={styles.answerLink}>Ler a resposta completa →</Text></Pressable>
                      {related.length ? <Text style={styles.relatedLabel}>Veja também:</Text> : null}
                      {related.map((item) => <Pressable key={item.slug} onPress={() => onOpenPill(item.slug)}><Text style={styles.relatedLink}>{item.title}</Text></Pressable>)}
                    </View>
                  </View>
                );
              }
              const fromBot = message.from === 'bot';
              return (
                <View key={message.id} style={fromBot ? styles.botRow : styles.userRow}>
                  <View style={[styles.bubble, fromBot ? styles.bubbleBot : styles.bubbleUser]}>
                    <Text style={fromBot ? styles.botText : styles.userText}>{message.text}</Text>
                  </View>
                </View>
              );
            })}
            {typing ? <View style={styles.botRow}><TypingDots /></View> : null}

            {!typing && messages.length ? (
              <View style={styles.chips}>
                {pendingQuestion ? (
                  <>
                    <Pressable onPress={() => { push({ from: 'user', kind: 'text', text: 'Enviar sem e-mail' }); sendQuestionToTeam(pendingQuestion, ''); }} style={styles.chip}><Text style={styles.chipText}>Enviar sem e-mail</Text></Pressable>
                    <WhatsAppChip label="Falar no WhatsApp" message={`${WHATSAPP_GREETING} ${pendingQuestion}`} strong={false} />
                    <Pressable onPress={() => { setPendingQuestion(null); botSays('Tudo bem! Se quiser, me pergunte outra coisa.', 300); }} style={styles.chip}><Text style={styles.chipText}>Não, obrigado(a)</Text></Pressable>
                  </>
                ) : chipMode === 'howto' ? (
                  <>
                    {HOW_TO_GUIDES.map((entry) => <Pressable key={entry.key} onPress={() => showHowTo(entry.key)} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>{entry.title}</Text></Pressable>)}
                  </>
                ) : chipMode === 'about' ? (
                  <>
                    {MENU_TOPICS.map((key) => <Pressable key={key} onPress={() => explainAbout(TOPIC_LABELS[key], key)} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>{TOPIC_LABELS[key]}</Text></Pressable>)}
                  </>
                ) : chipMode === 'profile' ? (
                  <>
                    <Pressable onPress={() => chooseProfile('sindicos')} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>Síndico(a) / subsíndico(a)</Text></Pressable>
                    <Pressable onPress={() => chooseProfile('moradores')} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>Morador(a)</Text></Pressable>
                  </>
                ) : (
                  <>
                    {TOPICS.map((topic) => <Pressable key={topic.label} onPress={() => ask(topic.query)} style={styles.chip}><Text style={styles.chipText}>{topic.label}</Text></Pressable>)}
                    <Pressable onPress={() => explainAbout('Quero saber sobre segurança e LGPD', 'security')} style={styles.chip}><Text style={styles.chipText}>🛡 Segurança e LGPD</Text></Pressable>
                    <Pressable onPress={() => explainAbout('Como entro no sistema?', 'login')} style={styles.chip}><Text style={styles.chipText}>Acessar o sistema</Text></Pressable>
                    <Pressable onPress={showHowToMenu} style={styles.chip}><Text style={styles.chipText}>Como usar o sistema</Text></Pressable>
                    <Pressable onPress={showAboutMenu} style={[styles.chip, styles.chipStrong]}><Text style={[styles.chipText, styles.chipStrongText]}>Conhecer o Lar em Dia</Text></Pressable>
                  </>
                )}
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <TextInput
              value={input}
              onChangeText={(value) => setInput(value.slice(0, 1000))}
              onSubmitEditing={submit}
              returnKeyType="send"
              placeholder={pendingQuestion ? 'Seu e-mail (opcional)' : 'Digite sua dúvida...'}
              placeholderTextColor="#98A2B3"
              autoCapitalize={pendingQuestion ? 'none' : 'sentences'}
              keyboardType={pendingQuestion ? 'email-address' : 'default'}
              style={styles.input}
            />
            <Pressable onPress={submit} style={({ pressed }) => [styles.send, pressed && { opacity: 0.85 }]}><Text style={styles.sendText}>➤</Text></Pressable>
          </View>
          <Text style={styles.disclaimer}>Conteúdo informativo. Não substitui a orientação de um advogado.</Text>
        </View>
      ) : null}

      {!open && teaser ? (
        <Pressable onPress={openChat} style={styles.teaser}>
          <Text style={styles.teaserText}>Oi! Sou a Lari 👋 Tem alguma dúvida de condomínio?</Text>
          <Pressable onPress={() => setTeaser(false)} hitSlop={8}><Text style={styles.teaserClose}>✕</Text></Pressable>
        </Pressable>
      ) : null}

      {!open ? (
        <Pressable onPress={openChat} style={styles.launcher} accessibilityLabel="Abrir chat com a Lari, assistente virtual">
          <Animated.View style={[styles.pulse, { opacity: pulseOpacity, transform: [{ scale: pulseScale }] }]} />
          <LariAvatar size={60} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', right: 0, bottom: 0, left: 0, top: 0, zIndex: 50, alignItems: 'flex-end', justifyContent: 'flex-end', padding: 16 },
  avatarRing: { flex: 1, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#fff', overflow: 'hidden' },
  onlineDot: { position: 'absolute', right: 0, bottom: 0, backgroundColor: C.green, borderWidth: 2, borderColor: '#fff' },
  launcher: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center', shadowColor: C.primary, shadowOpacity: 0.35, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 8 },
  pulse: { position: 'absolute', width: 60, height: 60, borderRadius: 30, backgroundColor: C.violet },
  teaser: { flexDirection: 'row', alignItems: 'center', gap: 10, maxWidth: 280, backgroundColor: C.surface, borderRadius: 16, borderBottomRightRadius: 4, paddingVertical: 12, paddingHorizontal: 14, marginBottom: 10, borderWidth: 1, borderColor: C.border, shadowColor: '#14243a', shadowOpacity: 0.14, shadowRadius: 18, shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  teaserText: { flex: 1, color: C.ink, fontWeight: '700', fontSize: 13.5, lineHeight: 19 },
  teaserClose: { color: C.muted, fontWeight: '900', fontSize: 12 },
  panel: { backgroundColor: C.surface, borderRadius: 20, overflow: 'hidden', borderWidth: 1, borderColor: C.border, shadowColor: '#14243a', shadowOpacity: 0.22, shadowRadius: 30, shadowOffset: { width: 0, height: 10 }, elevation: 12 },
  panelWide: { width: 380, height: 580, maxHeight: '90%' },
  panelPhone: { width: '100%', height: '88%' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  headerName: { color: '#fff', fontWeight: '900', fontSize: 15.5 },
  headerStatus: { color: 'rgba(255,255,255,0.85)', fontSize: 11.5, fontWeight: '600', marginTop: 2 },
  close: { width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' },
  closeText: { color: '#fff', fontWeight: '900', fontSize: 13 },
  body: { flex: 1, backgroundColor: '#F8F9FD' },
  bodyContent: { padding: 14, gap: 8 },
  botRow: { alignItems: 'flex-start' },
  userRow: { alignItems: 'flex-end' },
  bubble: { maxWidth: '86%', borderRadius: 16, paddingHorizontal: 13, paddingVertical: 10 },
  bubbleBot: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderBottomLeftRadius: 4 },
  bubbleUser: { backgroundColor: C.primary, borderBottomRightRadius: 4 },
  botText: { color: C.ink, fontSize: 14, lineHeight: 20 },
  userText: { color: '#fff', fontSize: 14, lineHeight: 20, fontWeight: '600' },
  typing: { flexDirection: 'row', gap: 5, paddingVertical: 14 },
  typingDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: C.violet },
  answer: { maxWidth: '94%' },
  answerCategory: { color: C.violet, fontSize: 10.5, fontWeight: '900', letterSpacing: 0.7 },
  answerTitle: { color: C.ink, fontSize: 14.5, fontWeight: '900', lineHeight: 19, marginTop: 4 },
  answerText: { color: C.ink, fontSize: 13.5, lineHeight: 19.5, marginTop: 6 },
  answerSources: { backgroundColor: '#EAF8F3', borderRadius: 10, padding: 10, marginTop: 10 },
  answerSourcesLabel: { color: C.ink, fontWeight: '900', fontSize: 12, marginBottom: 4 },
  answerSource: { color: C.ink, fontSize: 12, lineHeight: 17 },
  answerLink: { color: C.primary, fontWeight: '900', fontSize: 13, marginTop: 10 },
  relatedLabel: { color: C.muted, fontSize: 12, fontWeight: '800', marginTop: 10 },
  relatedLink: { color: C.primary, fontSize: 12.5, fontWeight: '700', marginTop: 4, textDecorationLine: 'underline' },
  independence: { backgroundColor: '#EEF0FE', borderLeftWidth: 3, borderLeftColor: C.primary, borderRadius: 8, padding: 10, marginTop: 8 },
  independenceText: { color: C.ink, fontSize: 13.5, lineHeight: 19.5 },
  bold: { fontWeight: '900' },
  stepsTitle: { color: C.ink, fontWeight: '900', fontSize: 13.5, marginTop: 12, marginBottom: 6 },
  stepRow: { flexDirection: 'row', gap: 8, marginBottom: 6 },
  stepNumber: { width: 20, height: 20, borderRadius: 10, backgroundColor: C.primary, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  stepNumberText: { color: '#fff', fontSize: 11, fontWeight: '900' },
  stepText: { flex: 1, color: C.ink, fontSize: 13, lineHeight: 18.5 },
  salesActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12 },
  featureGroup: { marginTop: 10 },
  featureGroupTitle: { color: C.primary, fontWeight: '900', fontSize: 13 },
  featureGroupItems: { color: C.ink, fontSize: 13, lineHeight: 19, marginTop: 2 },
  check: { color: C.green, fontWeight: '900', fontSize: 13, marginTop: 1 },
  followUpLabel: { color: C.muted, fontSize: 12, fontWeight: '800', marginTop: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  chip: { borderWidth: 1.5, borderColor: '#D9DCFB', backgroundColor: C.soft, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
  chipText: { color: C.primary, fontWeight: '800', fontSize: 12.5 },
  chipStrong: { backgroundColor: C.primary, borderColor: C.primary },
  chipStrongText: { color: '#fff' },
  chipWhatsApp: { backgroundColor: '#1FA855', borderColor: '#1FA855' },
  roadmapDot: { color: C.violet, fontWeight: '900', fontSize: 14, lineHeight: 18.5 },
  compareRow: { marginTop: 10 },
  compareBefore: { color: C.muted, fontSize: 12.5, lineHeight: 18, marginTop: 2 },
  compareAfter: { color: C.ink, fontSize: 13, lineHeight: 18.5, fontWeight: '700', marginTop: 2 },
  answerHook: { color: C.primary, fontSize: 13, lineHeight: 19, fontWeight: '700', marginTop: 10 },
  answerClosing: { color: C.muted, fontSize: 12, lineHeight: 17, fontStyle: 'italic', marginTop: 8 },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderTopWidth: 1, borderTopColor: C.border, backgroundColor: C.surface },
  input: { flex: 1, minHeight: 44, borderWidth: 1.5, borderColor: C.border, borderRadius: 22, paddingHorizontal: 14, color: C.ink, fontSize: 14, backgroundColor: '#F8F9FD' },
  send: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.primary, alignItems: 'center', justifyContent: 'center' },
  sendText: { color: '#fff', fontSize: 16, fontWeight: '900' },
  disclaimer: { color: C.muted, fontSize: 10.5, textAlign: 'center', paddingBottom: 8, backgroundColor: C.surface },
});
