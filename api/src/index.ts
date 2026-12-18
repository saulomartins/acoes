import { app } from './app';
import { config } from './config';
import { startBillingReminderScheduler } from './jobs/billingReminderScheduler';

app.listen(config.port, () => console.log(`API running on port ${config.port}`));
// DISABLE_SCHEDULER=1: só para rodar localmente com uma cópia de dados reais
// e o e-mail ligado, sem que a rotina diária (que roda ao subir) mande
// avisos de verdade aos moradores. Em produção a variável não existe.
if (process.env.DISABLE_SCHEDULER === '1') console.log('Rotina diária desligada (DISABLE_SCHEDULER=1).');
else startBillingReminderScheduler();
