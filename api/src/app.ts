import express from 'express';
import authRoutes from './routes/authRoutes';
import condominiumRoutes from './routes/condominiumRoutes';
import googleDriveRoutes from './routes/googleDriveRoutes';
import invoiceRoutes from './routes/invoiceRoutes';
import notificationRoutes from './routes/notificationRoutes';
import userRoutes from './routes/userRoutes';
import unitTypeRoutes from './routes/unitTypeRoutes';
import unitExtraChargeRoutes from './routes/unitExtraChargeRoutes';
import unitConsumptionRoutes from './routes/unitConsumptionRoutes';
import billingRoutes from './routes/billingRoutes';
import interWebhookRoutes from './routes/interWebhookRoutes';
import mercadoPagoWebhookRoutes from './routes/mercadoPagoWebhookRoutes';
import unitRoutes from './routes/unitRoutes';
import debtRoutes from './routes/debtRoutes';
import reportRoutes from './routes/reportRoutes';
import bankConfigurationRoutes from './routes/bankConfigurationRoutes';
import accountabilityRoutes from './routes/accountabilityRoutes';
import accountabilityAttachmentRoutes from './routes/accountabilityAttachmentRoutes';
import accountabilityDocumentRoutes from './routes/accountabilityDocumentRoutes';
import agreementRoutes from './routes/agreementRoutes';
import platformPlanRoutes from './routes/platformPlanRoutes';
import leadRoutes from './routes/leadRoutes';
import auditLogRoutes from './routes/auditLogRoutes';
import economicIndexRoutes from './routes/economicIndexRoutes';
import regulationArticleRoutes from './routes/regulationArticleRoutes';
import occurrenceRoutes from './routes/occurrenceRoutes';
import occurrenceAttachmentRoutes from './routes/occurrenceAttachmentRoutes';
import infractionNoticeRoutes from './routes/infractionNoticeRoutes';
import pollRoutes from './routes/pollRoutes';
import spaceReservationRoutes from './routes/spaceReservationRoutes';
import portariaRoutes from './routes/portariaRoutes';
import clearanceRoutes from './routes/clearanceRoutes';
import helpRoutes from './routes/helpRoutes';
import supportRoutes from './routes/supportRoutes';
import pillRoutes from './routes/pillRoutes';
import { config } from './config';

export const app = express();

const originMatches = (origin: string, configuredOrigin: string) => {
  if (!configuredOrigin.includes('*')) return origin === configuredOrigin;
  const escaped = configuredOrigin.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-zA-Z0-9-]+');
  return new RegExp(`^${escaped}$`).test(origin);
};

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && config.allowedOrigins.some(configuredOrigin => originMatches(origin, configuredOrigin))) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
  }
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  return next();
});

app.disable('x-powered-by');
// Atrás do proxy do Railway: confia em UM salto, então req.ip é o IP que o
// proxy viu (o do cliente). Sem isso, todo mundo aparecia com o IP do proxy —
// o limite de tentativas de login virava um balde único e a auditoria não
// registrava a origem. Não usar `true`: aceitaria X-Forwarded-For forjado.
app.set('trust proxy', 1);
// A API só devolve JSON e PDFs; estes cabeçalhos fecham o básico (sniffing de
// tipo, embutir em iframe de terceiros, vazar a URL de origem).
app.use((_req, res, next) => {
  res.header('X-Content-Type-Options', 'nosniff');
  res.header('X-Frame-Options', 'DENY');
  res.header('Referrer-Policy', 'no-referrer');
  next();
});

app.use(express.json());

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

app.use('/auth', authRoutes);
app.use('/webhooks/inter', interWebhookRoutes);
app.use('/webhooks/mercadopago', mercadoPagoWebhookRoutes);
app.use('/condominiums', condominiumRoutes);
app.use('/google-drive', googleDriveRoutes);
app.use('/users', userRoutes);
app.use('/unit-types', unitTypeRoutes);
app.use('/unit-extra-charges', unitExtraChargeRoutes);
app.use('/unit-consumption', unitConsumptionRoutes);
app.use('/units', unitRoutes);
app.use('/invoices', invoiceRoutes);
app.use('/debts', debtRoutes);
app.use('/agreements', agreementRoutes);
app.use('/billing', billingRoutes);
app.use('/notifications', notificationRoutes);
app.use('/reports', reportRoutes);
app.use('/bank-configurations', bankConfigurationRoutes);
app.use('/accountability', accountabilityRoutes);
app.use('/accountability-attachments', accountabilityAttachmentRoutes);
app.use('/accountability-documents', accountabilityDocumentRoutes);
app.use('/platform-plans', platformPlanRoutes);
app.use('/leads', leadRoutes);
app.use('/audit-log', auditLogRoutes);
app.use('/economic-indexes', economicIndexRoutes);
app.use('/regulation-articles', regulationArticleRoutes);
app.use('/occurrences', occurrenceRoutes);
app.use('/occurrence-attachments', occurrenceAttachmentRoutes);
app.use('/infraction-notices', infractionNoticeRoutes);
app.use('/polls', pollRoutes);
app.use('/space-reservations', spaceReservationRoutes);
app.use('/portaria', portariaRoutes);
app.use('/clearances', clearanceRoutes);
app.use('/help', helpRoutes);
app.use('/support', supportRoutes);
app.use('/pills', pillRoutes);

app.use((_req, res) => res.status(404).json({ message: 'route not found' }));

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (typeof error === 'object' && error && 'code' in error && error.code === '23505') {
    return res.status(409).json({ message: 'Registro duplicado.' });
  }

  console.error('Unhandled API error', error);
  return res.status(500).json({ message: 'Não foi possível concluir agora. Tente novamente em alguns minutos.' });
});
