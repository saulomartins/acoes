// Regras da Lari para reconhecer o assunto de uma pergunta digitada. Ficam
// fora do ChatAssistant (sem React Native) para poderem ser testadas com um
// script simples. Sem IA: só expressões regulares sobre o texto normalizado.
import { PRIVACY_FAQ, type FaqKey, type HowToKey } from '../content/landingContent';

export type { FaqKey, HowToKey };
export const normalize = (text: string) => text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export type AboutTopic = 'hiring' | 'features' | 'benefits' | 'independence' | 'login' | 'mobileApp' | 'security' | 'roadmap' | 'human' | 'compare' | 'demo' | 'contact';

const MENTIONS_PRODUCT = /(lar ?em ?dia|\bsistema\b|aplicativo|\bapp\b|software|plataforma|\bvoces\b)/;

// ---------- Assuntos extras: time humano, "como faço?", avaliação, evolução, comparação ----------
// Ordem importa: o que vai para o time humano vem primeiro (condição comercial
// e erro não podem cair numa resposta automática). Termos que também aparecem
// em assunto jurídico ("desconto de pontualidade", "contrato de aluguel",
// "quanto tempo leva a cobrança") só contam junto com uma menção ao produto.
export type ExtraIntent = { type: 'contact' } | { type: 'human' } | { type: 'howto'; guide: HowToKey } | { type: 'faq'; faq: FaqKey } | { type: 'roadmap' } | { type: 'compare' };

// "Tem Instagram?", "qual o WhatsApp?", "telefone para contato" → cartão de
// contato. "grupo de WhatsApp" é comparação, não pedido de contato.
const CONTACT_PATTERN = /(instagram|\binsta\b|redes? socia|facebook|tiktok|youtube|telefone|\bcontato\b|\bfone\b|(qual|tem|o|seu|numero (do|de)) (o )?(whatsapp|whats|zap)\b|(chamar|falar) (no|pelo) (whatsapp|whats|zap)|e-?mail (de|para) contato|qual (o )?(e-?mail|endereco)|onde (voces )?ficam|como (falo|entro em contato) com voces)/;

const COMPARE_PATTERN = /(planilha|caderno|grupo (de|do|no) (whats|zap)|continuar como|ficar como (esta|estou)|por que (eu )?(deveria )?(mudar|trocar|sair))/;
const ALWAYS_HUMAN = /(fidelidade|teste gratis|periodo (de )?teste|testar (de )?graca|falar com (um |uma |o |a |algum |alguma )?(humano|atendente|pessoa|equipe|time|suporte|alguem)|atendimento humano|\batendente\b|suporte tecnico|(deu|dando|da) erro|\bbug\b|travou|travando|nao carrega|nao (esta )?funciona|cobranca errada|boleto errado|cancel\w* (o |a |minha |nossa )?(sistema|assinatura|plano)|cancelamento (do|da) (sistema|assinatura|plano))/;
const HUMAN_WITH_PRODUCT = /(desconto|nota fiscal|\bgratis\b|de graca|implanta|quanto tempo (leva|demora)|contrato|cancelamento|cancelar)/;
const HOWTO_VERB = /\b(envi\w*|emit\w*|ger(o|ar|a)|public\w*|mand\w*|cri(o|ar|a)|mont\w*|aprov\w*|registr\w*|abr(o|ir|e)|lanc\w*|fa(co|zer|z))\b/;
const HOWTO_OBJECTS: Array<[RegExp, HowToKey]> = [
  [/(cobranca|boleto)/, 'cobranca'],
  [/(aviso|comunicado)/, 'aviso'],
  [/prestacao de contas/, 'prestacao'],
  [/reserva/, 'reserva'],
  [/(enquete|votacao)/, 'enquete'],
  [/(relato|reclamacao|solicitacao)/, 'relato'],
];

export const detectExtraIntent = (text: string): ExtraIntent | null => {
  const value = normalize(text);
  const mentionsProduct = MENTIONS_PRODUCT.test(value) || /(assinatura|mensalidade|\bplanos?\b)/.test(value);
  if (COMPARE_PATTERN.test(value) && !ALWAYS_HUMAN.test(value)) return { type: 'compare' };
  if (CONTACT_PATTERN.test(value) && !ALWAYS_HUMAN.test(value)) return { type: 'contact' };
  if (ALWAYS_HUMAN.test(value) || (mentionsProduct && HUMAN_WITH_PRODUCT.test(value))) return { type: 'human' };
  if (/\b(como|onde)\b/.test(value) && HOWTO_VERB.test(value)) {
    const match = HOWTO_OBJECTS.find(([pattern]) => pattern.test(value));
    if (match) return { type: 'howto', guide: match[1] };
  }
  if (/prestacao de contas/.test(value) && /(sozinh|automatic|pronta)/.test(value)) return { type: 'faq', faq: 'prestacao' };
  if (MENTIONS_PRODUCT.test(value) && /(assembleia|previsao orcamentaria|orcamento anual|previsao de orcamento)/.test(value)) return { type: 'roadmap' };
  return null;
};

// ---------- Privacidade ----------
// Pergunta de segurança/privacidade escrita livremente → qual das perguntas
// frequentes (PRIVACY_FAQ, mesma ordem) responde. null = mostra o panorama.
const PRIVACY_FAQ_MATCHERS: RegExp[] = [
  /(quem (ve|pode ver|tem acesso|enxerga)|outros moradores (veem|podem ver)|sindico (ve|pode ver))/,
  /(vend|propaganda|anuncio|publicidade|comercializ)/,
  /(senha)/,
  /(entr(ou|aram)|invad|hacke|us(ou|aram)|acess(ou|aram)|mexeu|mexeram).{0,25}(minha )?conta|nao fui eu|alguem (entrou|usou|acessou)|conta invadida|clonad/,
  /(documento|comprovante|arquivo|anexo|drive|nota fiscal|onde ficam)/,
  /(apag|exclu|corrig|delet|remov|alterar meus dados|direito)/,
  /(compartilh|parceir|terceir|fornecedor|quem recebe)/,
  /(sair do|deixar de usar|cancel|encerr|rescind)/,
  /(vazament|vazou|incidente|ataque|anpd)/,
];
export const matchPrivacyFaq = (text: string): number | null => {
  const value = normalize(text);
  const index = PRIVACY_FAQ_MATCHERS.findIndex((pattern) => pattern.test(value));
  return index >= 0 && index < PRIVACY_FAQ.length ? index : null;
};

// ---------- Sobre o Lar em Dia ----------
// Perguntas sobre o Lar em Dia em si (e não sobre direito condominial), e
// qual delas é: a ordem das regras importa. Acesso e aplicativo vêm antes
// porque "como entro no app?" também menciona o produto. Termos que também
// aparecem em assunto de condomínio só contam junto com uma menção ao
// produto — "quanto custa uma obra" e "proposta de acordo" são pílulas.
export const detectLarEmDiaIntent = (text: string): AboutTopic | null => {
  const value = normalize(text);
  if (/plano de reforma/.test(value)) return null;
  // Segurança e privacidade vêm antes do login: "minha senha é segura?" é
  // sobre proteção, não sobre como entrar ("esqueci minha senha" segue login).
  if (/(lgpd|privacidade|dados pessoais|meus dados|protecao de dados|seguranc|segur[oa]s?\b|vazament|vazou|hacke|invadi|criptograf|cookies?|anpd|nao fui eu|alguem (entrou|usou|acessou)|(vend|compartilh)\w* (os |meus )?dados|(apagar|excluir|deletar) (os |meus )?dados|quem (ve|pode ver|tem acesso a)( os)? meus)/.test(value)
    && !/esqueci/.test(value)) return 'security';
  if (/(\blogar\b|\blogin\b|loguin|entrar no (sistema|app|aplicativo|lar)|como (eu )?(entro|acesso|faco para entrar)|acessar (o sistema|minha conta|a plataforma|o app|o aplicativo)|esqueci (a |minha )?senha|minha senha|nao consigo (entrar|acessar))/.test(value)) return 'login';
  if (/(\bbaix(ar|o|e)\b|download|instal(ar|o|e)\b|android|iphone|\bios\b|play ?store|app ?store|google play|\bloja\b|celular|\bmobile\b|(tem|existe|possui|voces tem) (um )?(app|aplicativo))/.test(value)) return 'mobileApp';
  const mentionsProduct = MENTIONS_PRODUCT.test(value);
  if (/(contrat(?!os? de (aluguel|locacao))|assinatur|\bplanos?\b|demonstra|proposta(?! de acordo))/.test(value)) return 'hiring';
  if (mentionsProduct && /(\bpreco|quanto custa|\bvalor\b|mensalidade)/.test(value)) return 'hiring';
  if (/(administradora|\badministram\b|fazem a gestao|quem (faz|cuida) da gestao)/.test(value)) return 'independence';
  if (/(vantage|benefici|vale a pena)/.test(value) || (mentionsProduct && /(ajud|por ?que usar|melhora)/.test(value))) return 'benefits';
  if (mentionsProduct || /funcionalidade/.test(value)) return 'features';
  return null;
};
