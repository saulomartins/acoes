import React, { createContext, ReactNode, useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { API_BASE_URL, apiRequest, onPlatformSuspended, onSessionExpired, onSessionRefreshed, onViewAsEnded, refreshSession, setViewAsToken } from '../api/client';
import { isAppVisible } from '../services/attention';
import { registerForPushNotifications, unregisterPushNotifications } from '../services/pushNotifications';

type UserRole = 'admin_geral' | 'sindico' | 'subsindico' | 'proprietario' | 'inquilino' | 'porteiro';

type AuthUser = {
  id: string;
  username: string;
  role: UserRole;
  condominiumId: string | null;
  condominiumName?: string | null;
  fullName?: string | null;
  mustChangePassword?: boolean;
  termsAcceptedVersion?: string | null;
  termsAcceptedAt?: string | null;
  tourCompletedVersion?: string | null;
  tourCompletedAt?: string | null;
  // null = perfil padrão. Setado = um dos perfis extras listados em `profiles`.
  activeProfileId?: string | null;
  // Preenchido só durante "Ver como este usuário" (Suporte, admin_geral).
  viewAs?: ViewAsInfo | null;
};

export type ViewAsInfo = { sessionId: string; adminId: string; adminName: string | null; expiresAt: string };

// Um login pode ter mais de um perfil (ex.: síndico que também é
// proprietário de uma unidade) — id null é sempre o perfil padrão.
export type Profile = {
  id: string | null;
  role: UserRole;
  condominiumId: string | null;
  condominiumName: string | null;
};

// Chaves de externals/api/src/services/featureCatalog.ts — mantidas em
// sincronia manualmente (mesmo padrão já usado para outros pequenos
// vocabulários compartilhados entre backend e mobile neste projeto).
export type FeatureKey =
  | 'pessoas' | 'tipologias' | 'blocos_unidades' | 'prestacao_contas'
  | 'gestao_cobrancas' | 'gestao_debitos' | 'historico_acordos'
  | 'config_enviar_cobrancas' | 'cobrancas_adicionais'
  | 'painel' | 'painel_usuarios' | 'indicadores_boletos' | 'nada_consta'
  | 'avisos_comunicacao' | 'relatos_solicitacoes' | 'enquetes' | 'reserva_espacos' | 'regimento_ocorrencias'
  | 'consumo_individualizado' | 'conselho_fiscal' | 'portaria';

type AuthContextType = {
  user: AuthUser | null;
  userToken: string | null;
  isLoading: boolean;
  authError: string | null;
  pushStatus: 'idle' | 'registering' | 'registered' | 'permission_denied' | 'error';
  pushError: string | null;
  // null = admin_geral (sem condomínio único) ou ainda carregando — nesses
  // casos nada deve ser escondido por funcionalidade, só por papel.
  condominiumFeatures: Record<FeatureKey, boolean> | null;
  // Sempre tem ao menos o perfil padrão quando autenticado. Um seletor de
  // perfil só faz sentido exibir quando profiles.length > 1. No app nativo já
  // vem filtrado para só proprietário/inquilino (ver RESIDENT_ROLES) — o app
  // é exclusivo para moradores, síndico/subsíndico só existem na versão web.
  profiles: Profile[];
  // true logo após um login explícito (usuário/senha) quando a pessoa tem
  // mais de um perfil — AppNavigator usa isso pra mostrar a tela "Entrar
  // como" antes do painel. Nunca fica true numa retomada silenciosa de
  // sessão (reabrir o app), só em signIn().
  needsProfileSelection: boolean;
  // true no app nativo quando este login não tem nenhum perfil de morador
  // (proprietário/inquilino) para entrar — só síndico/subsíndico/admin, que
  // só existem na versão web. AppNavigator mostra uma tela bloqueando o
  // acesso em vez do painel.
  nativeAccessBlocked: boolean;
  // Mensagem de suspensão quando o condomínio deste morador está suspenso por
  // inadimplência da assinatura (api: platformSuspensionService.ts) — null
  // quando liberado. AppNavigator troca o app inteiro pela tela de aviso.
  platformSuspendedMessage: string | null;
  // "Tentar novamente" da tela de suspensão: pergunta de novo à API.
  recheckPlatformAccess: () => Promise<void>;
  signIn: (username: string, password: string) => Promise<void>;
  // "Entrar com biometria" na tela de login: a biometria já foi conferida
  // pelo aparelho; aqui só troca a credencial guardada por uma sessão.
  // Rejeita com InvalidBiometricLoginError quando o servidor não aceita mais
  // a credencial (aí ela deve ser descartada do aparelho).
  signInWithBiometrics: (biometricToken: string) => Promise<void>;
  signOut: () => Promise<void>;
  signUp: (username: string, password: string) => Promise<void>;
  updateUser: (user: AuthUser) => Promise<void>;
  switchProfile: (profileId: string | null) => Promise<void>;
  selectProfile: (profileId: string | null) => Promise<void>;
  // "Ver como este usuário" (Suporte, só admin_geral na web): troca o app
  // inteiro para a visão da pessoa, somente leitura. A conta do admin fica
  // guardada e volta com stopViewAs (ou sozinha quando a visualização vence).
  viewAs: ViewAsInfo | null;
  startViewAs: (targetUserId: string, condominiumId: string, reason: string) => Promise<void>;
  stopViewAs: () => Promise<void>;
};

type AuthResponse = {
  token: string;
  refreshToken?: string;
  user: AuthUser;
};

export const storage = {
  get: async (key: string) => {
    if (Platform.OS === 'web') return window.localStorage.getItem(key);
    return SecureStore.getItemAsync(key);
  },
  set: async (key: string, value: string) => {
    if (Platform.OS === 'web') {
      window.localStorage.setItem(key, value);
      return;
    }

    await SecureStore.setItemAsync(key, value);
  },
  delete: async (key: string) => {
    if (Platform.OS === 'web') {
      window.localStorage.removeItem(key);
      return;
    }

    await SecureStore.deleteItemAsync(key);
  },
};

const saveAuth = async (response: AuthResponse) => {
  await storage.set('userToken', response.token);
  await storage.set('authUser', JSON.stringify(response.user));

  if (response.refreshToken) {
    await storage.set('refreshToken', response.refreshToken);
  }
};

const clearAuth = async () => {
  await storage.delete('userToken');
  await storage.delete('refreshToken');
  await storage.delete('authUser');
};

const PUSH_TOKEN_KEY = 'expoPushToken';

export class InvalidBiometricLoginError extends Error {}

const requestAuth = async (path: '/auth/login' | '/auth/register' | '/auth/biometric/login', body: Record<string, string>) => {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const data = (await response.json().catch(() => null)) as AuthResponse | { message?: string } | null;
  if (!response.ok) {
    const message = data && 'message' in data && data.message ? data.message : 'Falha na autenticacao';
    if (path === '/auth/biometric/login' && response.status === 401) throw new InvalidBiometricLoginError(message);
    throw new Error(message);
  }

  if (!data || !('token' in data) || !data.token || !('user' in data)) {
    throw new Error('Resposta invalida do servidor');
  }

  return data;
};

// O app nativo (Android/iOS) é exclusivo para moradores — síndico e
// subsíndico só existem na versão web (app.laremdia.com.br). Filtrar aqui
// garante que nenhuma tela de seleção/troca de perfil no app chegue a listar
// esses papéis, mesmo que o login tenha perfis de gestão cadastrados.
const RESIDENT_ROLES: UserRole[] = ['proprietario', 'inquilino'];
const isNative = Platform.OS !== 'web';

const fetchProfiles = async (token: string): Promise<Profile[]> => {
  const response = await fetch(`${API_BASE_URL}/auth/profiles`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) return [];
  const data = (await response.json().catch(() => null)) as { profiles?: Profile[] } | null;
  const list = data?.profiles ?? [];
  return isNative ? list.filter(profile => RESIDENT_ROLES.includes(profile.role)) : list;
};

const switchProfileRequest = async (refreshToken: string, profileId: string | null) => {
  const response = await fetch(`${API_BASE_URL}/auth/switch-profile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken, profileId }),
  });

  const data = (await response.json().catch(() => null)) as AuthResponse | { message?: string } | null;
  if (!response.ok) {
    const message = data && 'message' in data && data.message ? data.message : 'Não foi possível trocar de perfil.';
    throw new Error(message);
  }
  if (!data || !('token' in data) || !data.token || !('user' in data)) {
    throw new Error('Resposta inválida do servidor');
  }

  return data;
};

export const AuthContext = createContext<AuthContextType>({
  user: null,
  userToken: null,
  isLoading: false,
  authError: null,
  pushStatus: 'idle',
  pushError: null,
  condominiumFeatures: null,
  profiles: [],
  needsProfileSelection: false,
  nativeAccessBlocked: false,
  platformSuspendedMessage: null,
  recheckPlatformAccess: async () => {},
  signIn: async () => {},
  signInWithBiometrics: async () => {},
  signOut: async () => {},
  signUp: async () => {},
  updateUser: async () => {},
  switchProfile: async () => {},
  selectProfile: async () => {},
  viewAs: null,
  startViewAs: async () => {},
  stopViewAs: async () => {},
});

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [userToken, setUserToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [pushStatus, setPushStatus] = useState<AuthContextType['pushStatus']>('idle');
  const [pushError, setPushError] = useState<string | null>(null);
  const [condominiumFeatures, setCondominiumFeatures] = useState<Record<FeatureKey, boolean> | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profilesLoaded, setProfilesLoaded] = useState(false);
  const [needsProfileSelection, setNeedsProfileSelection] = useState(false);
  const [nativeAccessBlocked, setNativeAccessBlocked] = useState(false);
  const [platformSuspendedMessage, setPlatformSuspendedMessage] = useState<string | null>(null);
  // Conta do admin guardada durante "Ver como este usuário". O token dele
  // continua no storage; aqui fica o usuário para voltar sem nova consulta.
  const [viewAsAdminUser, setViewAsAdminUser] = useState<AuthUser | null>(null);
  const viewAs = user?.viewAs ?? null;

  // Suspensão por inadimplência (só moradores são bloqueados por inteiro).
  // Pergunta ao entrar/trocar de perfil; falha de rede não bloqueia ninguém.
  const checkPlatformAccess = async (token: string | null, role: UserRole | undefined) => {
    if (!token || !role || !RESIDENT_ROLES.includes(role)) { setPlatformSuspendedMessage(null); return; }
    try {
      // apiRequest renova o token vencido pelo mutex único de client.ts.
      const data = await apiRequest<{ suspended: boolean; message?: string }>('/auth/access-status', token);
      setPlatformSuspendedMessage(data.suspended ? data.message || 'O acesso ao Lar em Dia está temporariamente indisponível para o seu condomínio. Para mais informações, entre em contato com a administração do condomínio.' : null);
    } catch {
      // offline ou erro: mantém o estado atual
    }
  };

  // Os efeitos abaixo dependem de "está logado", não do token em si: o token
  // muda a cada renovação (15 min) e isso não deve recarregar menu, perfis ou
  // o registro de push. As chamadas usam apiRequest, que lê o token atual.
  const signedIn = !!userToken;

  useEffect(() => { void checkPlatformAccess(userToken, user?.role); }, [signedIn, user?.id, user?.role]);
  useEffect(() => onPlatformSuspended(message => {
    if (user && RESIDENT_ROLES.includes(user.role)) setPlatformSuspendedMessage(message);
  }), [user?.id, user?.role]);

  const recheckPlatformAccess = async () => {
    const token = (await storage.get('userToken')) || userToken;
    await checkPlatformAccess(token, user?.role);
  };

  useEffect(() => {
    const stopRefreshed = onSessionRefreshed(session => {
      setUserToken(session.token);
      if (session.user) setUser(session.user as AuthUser);
    });
    const stopExpired = onSessionExpired(() => {
      void clearAuth();
      setUserToken(null);
      setUser(null);
      setNeedsProfileSelection(false);
      setNativeAccessBlocked(false);
      setAuthError('Sua sessão expirou. Entre novamente.');
    });
    return () => { stopRefreshed(); stopExpired(); };
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const token = await storage.get('userToken');
        const refreshToken = await storage.get('refreshToken');
        const storedUser = await storage.get('authUser');

        if (refreshToken) {
          try {
            // Compartilha o mutex de renovação com api/client.ts: se uma tela
            // já disparou uma renovação (401 em polling), esta chamada espera
            // o mesmo resultado em vez de reapresentar o refresh token antigo
            // em paralelo — evitar essa corrida é o que impede o backend de
            // interpretar como reuso indevido e revogar todas as sessões.
            const result = await refreshSession();
            if (result?.user) {
              setUserToken(result.token);
              setUser(result.user as AuthUser);
              return;
            }
            // Sessão encerrada no servidor: onSessionExpired já limpou tudo.
            if (!result) return;
          } catch (error) {
            // Se estiver offline, mantém a sessão já armazenada no aparelho.
            console.warn('Could not refresh auth session', error);
          }
        }

        if (token && storedUser) {
          setUserToken(token);
          setUser(JSON.parse(storedUser) as AuthUser);
        }
      } catch (e) {
        // Falhas temporárias (por exemplo, aparelho offline) não encerram a sessão.
        console.warn('Failed to restore auth session', e);
      } finally {
        setIsLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    // Na visualização como usuário este aparelho (do admin) nunca se registra
    // para receber os pushes da pessoa visualizada.
    if (!userToken || !user || user.viewAs) {
      setPushStatus('idle');
      setPushError(null);
      return;
    }

    let active = true;
    setPushStatus('registering');
    setPushError(null);
    registerForPushNotifications(userToken)
      .then(async pushToken => {
        if (!active) return;
        if (pushToken) {
          await storage.set(PUSH_TOKEN_KEY, pushToken);
          setPushStatus('registered');
        } else {
          setPushStatus('permission_denied');
          setPushError('Permita as notificacoes nas configuracoes do aparelho.');
        }
      })
      .catch(error => {
        if (!active) return;
        const message = error instanceof Error ? error.message : 'Falha ao registrar este aparelho.';
        setPushStatus('error');
        setPushError(message);
        console.warn('Failed to register push notifications', error);
      });

    return () => { active = false; };
  }, [signedIn, user?.id]);

  useEffect(() => {
    if (!userToken || !user) {
      setCondominiumFeatures(null);
      return;
    }
    if (user.role === 'admin_geral') {
      setCondominiumFeatures(null);
      return;
    }
    let active = true;
    // apiRequest usa o token salvo e renova se venceu. Numa falha (offline,
    // servidor fora) mantém as funcionalidades já carregadas — zerar aqui
    // esconderia o menu inteiro por causa de um erro passageiro.
    const loadFeatures = () => apiRequest<{ condominiumFeatures?: Record<FeatureKey, boolean> | null }>('/auth/me', userToken)
      .then(data => {
        if (active) setCondominiumFeatures(data?.condominiumFeatures ?? ({} as Record<FeatureKey,boolean>));
      })
      .catch(() => { if (active) setCondominiumFeatures(current => current ?? ({} as Record<FeatureKey,boolean>)); });
    setCondominiumFeatures(null);
    loadFeatures();
    // Pula a rodada com a aba escondida ou o app em segundo plano.
    const timer=setInterval(()=>{ if (isAppVisible()) void loadFeatures(); },60_000);
    return () => { active = false; clearInterval(timer); };
  }, [signedIn, user?.id, user?.role]);

  useEffect(() => {
    if (!userToken || !user) {
      setProfiles([]);
      setProfilesLoaded(false);
      return;
    }
    // Visualização como usuário: sem troca de perfil (a troca usaria o
    // refresh token do admin).
    if (user.viewAs) {
      setProfiles([]);
      setProfilesLoaded(true);
      return;
    }
    let active = true;
    fetchProfiles(userToken)
      .then(list => { if (active) { setProfiles(list); setProfilesLoaded(true); } })
      .catch(() => { if (active) { setProfiles([]); setProfilesLoaded(true); } });
    return () => { active = false; };
  }, [signedIn, user?.id]);

  // No app nativo, o perfil ativo nunca pode ficar em síndico/subsíndico/admin
  // (isso é o que fazia aparecer opções de gestão no menu — o menu já filtra
  // por user.role, então a garantia real é aqui). Cobre tanto o login quanto
  // a retomada silenciosa de sessão (reabrir o app): se há exatamente um
  // perfil de morador, troca sozinho; se há mais de um, mostra "Entrar como"
  // (só com opções de morador, já filtradas em fetchProfiles); se não há
  // nenhum, bloqueia o acesso — essa conta só existe na versão web.
  useEffect(() => {
    if (!isNative || !profilesLoaded || !user || needsProfileSelection) return;
    if (RESIDENT_ROLES.includes(user.role)) {
      setNativeAccessBlocked(false);
      return;
    }
    if (profiles.length === 0) {
      setNativeAccessBlocked(true);
      return;
    }
    setNativeAccessBlocked(false);
    if (profiles.length === 1) {
      switchProfile(profiles[0].id).catch(() => {});
    } else {
      setNeedsProfileSelection(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profilesLoaded, user?.id, user?.role, profiles, needsProfileSelection]);

  const applyAuthResponse = async (response: AuthResponse) => {
    await saveAuth(response);
    setUserToken(response.token);
    setUser(response.user);
  };

  const signInWith = async (request: () => Promise<AuthResponse>) => {
    setIsLoading(true);
    setAuthError(null);
    try {
      const response = await request();
      await applyAuthResponse(response);
      // Login explícito (não retomada de sessão): se a pessoa tem mais de um
      // perfil, o AppNavigator mostra a tela "Entrar como" antes do painel.
      const list = await fetchProfiles(response.token).catch(() => []);
      setProfiles(list);
      setNeedsProfileSelection(list.length > 1);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Falha ao entrar';
      setAuthError(message);
      throw e;
    } finally {
      setIsLoading(false);
    }
  };

  const signIn = (username: string, password: string) =>
    signInWith(() => requestAuth('/auth/login', { username: username.trim(), password }));

  const signInWithBiometrics = (biometricToken: string) =>
    signInWith(() => requestAuth('/auth/biometric/login', { biometricToken }));

  const signUp = async (username: string, password: string) => {
    setIsLoading(true);
    setAuthError(null);
    try {
      const response = await requestAuth('/auth/register', { username: username.trim(), password });
      await applyAuthResponse(response);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Falha ao registrar';
      setAuthError(message);
      throw e;
    } finally {
      setIsLoading(false);
    }
  };

  const updateUser = async (nextUser: AuthUser) => {
    await storage.set('authUser', JSON.stringify(nextUser));
    setUser(nextUser);
  };

  const switchProfile = async (profileId: string | null) => {
    if (user?.viewAs) throw new Error('Saia da visualização para trocar de perfil.');
    const refreshToken = await storage.get('refreshToken');
    if (!refreshToken) throw new Error('Sessão expirada. Entre novamente.');
    setIsLoading(true);
    setAuthError(null);
    try {
      const response = await switchProfileRequest(refreshToken, profileId);
      await applyAuthResponse(response);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Não foi possível trocar de perfil.';
      setAuthError(message);
      throw e;
    } finally {
      setIsLoading(false);
    }
  };

  // Usada pela tela "Entrar como" logo após o login (quando há mais de um
  // perfil). Diferente de switchProfile (troca a qualquer momento dentro do
  // app), esta só resolve a seleção pendente do login atual.
  const selectProfile = async (profileId: string | null) => {
    try {
      if (profileId !== (user?.activeProfileId ?? null)) {
        await switchProfile(profileId);
      }
    } finally {
      setNeedsProfileSelection(false);
    }
  };

  // Volta para a conta do admin. `notifyServer` = false quando a própria API
  // já disse que a visualização acabou (vencida ou encerrada).
  const restoreAdminSession = async (notifyServer: boolean) => {
    const viewToken = user?.viewAs ? userToken : null;
    setViewAsToken(null);
    if (notifyServer && viewToken) {
      await fetch(`${API_BASE_URL}/auth/view-as/end`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewToken}` } }).catch(() => null);
    }
    const adminToken = await storage.get('userToken');
    const storedAdmin = await storage.get('authUser');
    const adminUser = viewAsAdminUser || (storedAdmin ? JSON.parse(storedAdmin) as AuthUser : null);
    setViewAsAdminUser(null);
    if (!adminToken || !adminUser) {
      // Sessão do admin sumiu nesse meio tempo: volta ao login em vez de
      // ficar num estado misto.
      setUserToken(null);
      setUser(null);
      return;
    }
    setUserToken(adminToken);
    setUser(adminUser);
  };

  const startViewAs = async (targetUserId: string, condominiumId: string, reason: string) => {
    if (!userToken || !user || user.role !== 'admin_geral' || user.viewAs) throw new Error('Somente o administrador geral pode ver o app como outro usuário.');
    const response = await apiRequest<{ token: string; user: AuthUser; expiresAt: string }>(
      `/support/users/${targetUserId}/view-as`, userToken,
      { method: 'POST', body: JSON.stringify({ condominiumId, reason }) },
    );
    setViewAsAdminUser(user);
    setViewAsToken(response.token);
    setNeedsProfileSelection(false);
    setUserToken(response.token);
    setUser(response.user);
  };

  const stopViewAs = () => restoreAdminSession(true);

  useEffect(() => onViewAsEnded(() => {
    void restoreAdminSession(false);
    setAuthError('A visualização como usuário terminou. Você voltou para a sua conta.');
  }));

  // Volta sozinho quando a visualização vence (30 min), mesmo sem nenhuma
  // chamada à API nesse meio tempo.
  useEffect(() => {
    if (!viewAs) return;
    const remaining = new Date(viewAs.expiresAt).getTime() - Date.now();
    const timer = setTimeout(() => { void restoreAdminSession(true); }, Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [viewAs?.sessionId]);

  const signOut = async () => {
    // Durante a visualização, "Sair" só encerra a visualização — nunca desloga
    // o admin nem a pessoa visualizada.
    if (user?.viewAs) { await stopViewAs(); return; }
    setIsLoading(true);
    setAuthError(null);
    try {
      const refreshToken = await storage.get('refreshToken');
      const pushToken = await storage.get(PUSH_TOKEN_KEY);
      if (userToken && pushToken) {
        await unregisterPushNotifications(userToken, pushToken).catch(() => null);
        await storage.delete(PUSH_TOKEN_KEY);
      }
      if (refreshToken) {
        await fetch(`${API_BASE_URL}/auth/logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        }).catch(() => null);
      }

      await clearAuth();
      setUserToken(null);
      setUser(null);
      setNeedsProfileSelection(false);
      setNativeAccessBlocked(false);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthContext.Provider value={{ user, userToken, isLoading, authError, pushStatus, pushError, condominiumFeatures, profiles, needsProfileSelection, nativeAccessBlocked, platformSuspendedMessage, recheckPlatformAccess, signIn, signInWithBiometrics, signOut, signUp, updateUser, switchProfile, selectProfile, viewAs, startViewAs, stopViewAs }}>
      {children}
    </AuthContext.Provider>
  );
};

export default AuthProvider;
