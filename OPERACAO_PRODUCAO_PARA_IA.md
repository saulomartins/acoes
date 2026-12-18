# Runbook de produção para outra IA

Este documento descreve como uma IA deve validar e publicar o Lar em Dia sem
expor segredos nem sobrescrever alterações locais.

## Arquitetura e destinos oficiais

| Componente | Plataforma | Destino |
| --- | --- | --- |
| Web | Cloudflare Pages | `https://gestaolaremdia.com` |
| Projeto web | Cloudflare Pages | `lar-em-dia` |
| API | Railway | `https://acoes-production.up.railway.app` |
| Serviço da API | Railway | projeto `agile-amazement`, serviço `acoes`, ambiente `production` |
| Banco | Railway PostgreSQL | recurso `Postgres` do projeto `agile-amazement` |
| Android APK | Expo EAS | projeto `6c015dce-36b8-4c36-841b-23ea66a334ee` |

O repositório Git está nesta pasta. A API está em `api` e o aplicativo
Expo/React Native está em `mobile`.

## Regras para a IA operadora

1. Ler `git status --short` antes de tudo. Não descartar, resetar nem substituir
   mudanças locais; elas pertencem ao usuário.
2. Nunca imprimir, copiar para o documento ou versionar tokens, senhas,
   certificados, `.env` ou valores retornados por `railway variables`.
3. Pedir autorização explícita antes de enviar o código a um serviço externo.
   Login em navegador, deploy, migração e envio ao EAS são ações externas.
4. Fazer build local antes de cada deploy.
5. Usar o projeto Cloudflare `lar-em-dia`. O projeto antigo
   `condominio-app` não controla o domínio oficial.
6. O Railway tem como root directory `/externals/api`. Ao usar `railway up`,
   executar a partir da pasta que contém `api`, isto é, a raiz deste repositório.
7. Não executar `npm audit fix --force` durante um deploy. Isso pode introduzir
   mudanças incompatíveis e deve ser tratado em uma tarefa separada.

No Windows, se a política do PowerShell bloquear arquivos `.ps1`, chamar as
CLIs pelos executáveis `.cmd`, por exemplo:

```powershell
& "$env:APPDATA\npm\wrangler.cmd" whoami
& "$env:APPDATA\npm\railway.cmd" status
& "$env:APPDATA\npm\eas.cmd" whoami
```

## 1. Validação local

Na raiz do repositório:

```powershell
git status --short
git branch --show-current
git remote -v

Set-Location api
npm.cmd run build

Set-Location ..\mobile
$env:EXPO_PUBLIC_API_URL = 'https://acoes-production.up.railway.app'
npm.cmd run build:web
```

Interromper se algum build falhar. Corrigir e repetir antes de publicar.

## 2. Publicação da API no Railway

Confirmar que a CLI aponta para:

- projeto: `agile-amazement`
- ambiente: `production`
- serviço: `acoes`

```powershell
& "$env:APPDATA\npm\railway.cmd" login
& "$env:APPDATA\npm\railway.cmd" status
```

Executar o upload na raiz do repositório, a pasta que contém `api`:

```powershell
& "$env:APPDATA\npm\railway.cmd" up --service acoes --environment production
& "$env:APPDATA\npm\railway.cmd" deployment list --service acoes --environment production
```

Se o build falhar, obter o ID e consultar:

```powershell
& "$env:APPDATA\npm\railway.cmd" logs --build ID_DO_DEPLOY --lines 200
```

Só avançar quando o deploy novo aparecer como `SUCCESS`. Conferir a
inicialização:

```powershell
& "$env:APPDATA\npm\railway.cmd" logs --deployment ID_DO_DEPLOY --lines 100
```

## 3. Atualização do banco

`api/src/db/schema.sql` usa operações idempotentes como `create table if not
exists` e `alter table ... add column if not exists`. Ainda assim, revisar o
diff do schema antes de cada execução e procurar por `drop`, alterações de tipo
ou operações destrutivas.

O hostname `postgres.railway.internal` só resolve dentro do Railway. Portanto,
não usar `railway run` local para esta migração. Executar dentro do contêiner.

O caminho abaixo (`npm run db:setup`) **falha hoje** com
`FATAL ERROR: Reached heap limit Allocation failed` — o `ts-node` compila o
projeto inteiro em memória e estoura o limite do contêiner:

```powershell
# NÃO usar: estoura a memória do contêiner
& "$env:APPDATA\npm\railway.cmd" ssh --service acoes --environment production "npm run db:setup"
```

Use a versão já compilada pelo deploy. O `tsc` não copia o `.sql` para o
`dist`, então é preciso copiar o schema antes:

```powershell
& "$env:APPDATA\npm\railway.cmd" ssh --service acoes --environment production `
  "mkdir -p dist/db && cp src/db/schema.sql dist/db/schema.sql && node dist/scripts/setupDatabase.js"
```

O resultado esperado é:

```text
Database "railway" already exists.
Schema applied successfully.
```

Para migrações futuras, preferir arquivos versionados, idempotentes e com
rollback documentado. Fazer backup antes de qualquer migração destrutiva.

## 4. Publicação web no Cloudflare Pages

Gerar novamente o build com o endpoint oficial e publicar no projeto correto:

```powershell
Set-Location mobile
$env:EXPO_PUBLIC_API_URL = 'https://acoes-production.up.railway.app'
npm.cmd run build:web

& "$env:APPDATA\npm\wrangler.cmd" login
& "$env:APPDATA\npm\wrangler.cmd" pages project list
& "$env:APPDATA\npm\wrangler.cmd" pages deploy dist --project-name lar-em-dia --branch master
```

Guardar a URL imutável retornada pelo deploy. O domínio
`https://gestaolaremdia.com` deve apontar para a nova produção.

## 5. APK Android pelo Expo EAS

O perfil `production-apk` em `mobile/eas.json` gera um APK de distribuição
interna e injeta a URL oficial da API.

Depois de obter autorização explícita do usuário para enviar o código ao Expo:

```powershell
Set-Location mobile
& "$env:APPDATA\npm\eas.cmd" login --browser
& "$env:APPDATA\npm\eas.cmd" whoami
& "$env:APPDATA\npm\eas.cmd" build --platform android --profile production-apk --non-interactive
```

Ao terminar, registrar a URL do artefato e baixá-lo para uma pasta de release
do workspace, sem versionar o APK. Validar ao menos:

- instalação em aparelho ou emulador;
- abertura sem crash;
- login e uma chamada autenticada;
- endpoint compilado igual a `https://acoes-production.up.railway.app`;
- versão e ícone corretos.

Para a Google Play, o artefato adequado é AAB, não APK:

```powershell
& "$env:APPDATA\npm\eas.cmd" build --platform android --profile production --non-interactive
```

Não enviar à Play Store automaticamente sem autorização específica.

## 6. Smoke tests pós-publicação

```powershell
$targets = @(
  'https://acoes-production.up.railway.app/health',
  'https://gestaolaremdia.com'
)

foreach ($target in $targets) {
  $response = Invoke-WebRequest -Uri $target -UseBasicParsing -TimeoutSec 30
  "$target => $($response.StatusCode)"
}
```

Resultado esperado: HTTP `200` nos dois endereços. Depois, testar manualmente:

1. carregar o site em janela anônima;
2. fazer login;
3. abrir uma tela que consulta a API;
4. verificar o console do navegador e os logs Railway;
5. confirmar que não há erros CORS ou respostas 5xx.

## 7. Rollback

- Railway: localizar o último deploy `SUCCESS` anterior no painel ou na lista
  de deployments e fazer redeploy/rollback para ele.
- Cloudflare Pages: no painel do projeto `lar-em-dia`, promover novamente o
  deployment anterior.
- Banco: não tentar rollback improvisado. Usar o backup e o script de rollback
  preparados para a migração específica.
- APK: manter o link/build anterior disponível até concluir os testes da nova
  versão.

Após rollback, repetir os smoke tests e registrar qual versão voltou a operar.

## 8. Central de instaladores Android e iOS

A rota autenticada `Instalar aplicativo` exibe sempre o registro ativo mais
recente de cada plataforma. Usuários comuns podem baixar/abrir a instalação; o
perfil `admin_geral` também pode publicar, reativar e remover versões.

- Android: o administrador pode enviar um APK de até 150 MB. O arquivo fica no
  volume persistente em `/data/mobile-releases`, fora da imagem do deploy.
- iOS: cadastrar uma versão e o link HTTPS oficial da App Store ou TestFlight.
  Não armazenar nem oferecer IPA genérico, pois a instalação depende da
  assinatura e distribuição Apple.
- Metadados e histórico ficam na tabela `mobile_releases`.
- API: `/mobile-releases`.
- Tela: `mobile/src/screens/MobileReleases.tsx`.

Para cadastrar uma versão pela interface:

1. Entrar como `admin_geral`.
2. Abrir `Instalar aplicativo`.
3. Escolher Android ou iOS.
4. Informar versão, build e notas.
5. Para Android, selecionar o APK; para iOS, informar App Store/TestFlight.
6. Publicar e confirmar que o cartão superior mostra a nova versão.

Para inicialização auditável de um APK já produzido, há um comando interno que
baixa o artefato, valida SHA-256, grava no volume e cria o registro:

```powershell
& "$env:APPDATA\npm\railway.cmd" ssh --service acoes --environment production `
  npm run releases:seed-android -- URL VERSION BUILD SHA256
```

Nunca executar o seed sem checksum obtido previamente do artefato assinado.

### Fluxo obrigatório automatizado para todo APK

Toda nova versão Android deve usar o pipeline abaixo. Ele:

1. envia o build `production-apk` ao EAS;
2. aguarda a assinatura com a keystore oficial;
3. baixa o arquivo para `externals/releases`;
4. nomeia como `lar-em-dia-VERSAO-build-NUMERO-production.apk`;
5. calcula o SHA-256;
6. valida a assinatura com `apksigner`;
7. copia o mesmo artefato, conferido pelo hash, para o volume Railway;
8. cadastra/promove a versão no módulo `Instalar aplicativo`;
9. grava `releases/latest-android-release.json` como comprovante.

Comando completo:

```powershell
Set-Location mobile
npm.cmd run release:apk
```

Como a fila EAS pode levar horas, é permitido iniciar e retomar:

```powershell
# Envia e retorna o buildId sem ficar bloqueado
npm.cmd run release:apk:start

# Consulta sem baixar/publicar
npm.cmd run release:apk:check -- --build-id BUILD_ID

# Quando concluído, baixa, valida e publica automaticamente
npm.cmd run release:apk:resume -- --build-id BUILD_ID
```

Para testar download e assinatura sem publicar na central:

```powershell
node scripts/publish-apk.js --build-id BUILD_CONCLUIDO --no-publish
```

Nesse modo, o comprovante é `releases/last-validated-apk.json`. APKs e arquivos
de estado em `releases` são ignorados pelo Git; nunca versionar binários.

## Registro da publicação de 28/07/2026

- Web: deployment corrigido `05d53cf7.lar-em-dia.pages.dev`, HTTP 200.
- Domínio oficial: `gestaolaremdia.com`, HTTP 200.
- Correção web: o arquivo `.env` local embutia `http://localhost:3000` no
  bundle. `mobile/src/api/client.ts` agora recusa endpoints loopback em builds
  de produção e usa a API Railway. O bundle publicado contém
  `https://acoes-production.up.railway.app`; o POST de smoke test chegou ao
  endpoint `/auth/login` e recebeu CORS para o domínio oficial.
- API: deployment Railway `d8d2cdc9-c6ba-44df-bc61-5dd986c7f175`,
  substituído pelo deployment `b1eef112-6fd1-4fbb-887d-c068dae6fde8`,
  status `SUCCESS`.
- Health da API: HTTP 200.
- Banco: schema aplicado com sucesso no PostgreSQL de produção.
- Histórico de acordos: corrigido erro 500 causado pela ausência da coluna
  `debt_agreements.canceled_all_boletos_at` na tabela existente. O schema agora
  possui `alter table ... add column if not exists` para todas as colunas de
  cancelamento de acordos e parcelas; `npm run db:setup` foi executado dentro
  do contêiner após o deploy. Nenhum novo erro foi registrado nos logs
  posteriores à migração.
- APK: autorizado e enviado ao EAS. Build
  `95799164-75bf-455b-881b-7d63b23bc4d2`, Android `1.0.0`, versionCode `3`,
  perfil `production-apk`; aguardando executor na fila normal no momento deste
  registro. Página do build:
  `https://expo.dev/accounts/saulomartins/projects/lar-em-dia/builds/95799164-75bf-455b-881b-7d63b23bc4d2`.
- APK de produção disponível imediatamente: build EAS concluído
  `aeee9c3c-4082-4d1f-9ec6-d7690ff07d60`, pacote
  `com.appcond.condominio`, versão `1.0.0`, versionCode `3`, minSdk `24` e
  targetSdk `36`. Arquivo local:
  `releases/lar-em-dia-1.0.0-build-3-production.apk` (67.895.000 bytes).
  SHA-256:
  `70288854ABA1EEC4491683CCD8BBA49F0A9419567C8E04BC99F4109DBE81C7D5`.
  A assinatura APK Scheme v2 foi validada com `apksigner`; há um signer RSA de
  2048 bits.
- Central de instaladores: API Railway deployment
  `7acae8e2-e8cc-4b30-b89d-5e01c190d56e`, web Cloudflare deployment
  `b829fc5b.lar-em-dia.pages.dev`. Android `1.0.0` build `3` foi copiado para o
  volume persistente e cadastrado como versão atual após validação do SHA-256.
  O iOS está pronto para receber o link da App Store/TestFlight quando
  disponível.

## Publicação 1.1.0 de 28/07/2026

- Web: deployment Cloudflare `a979b114.lar-em-dia.pages.dev`; domínio
  `gestaolaremdia.com` validado com HTTP 200 e bundle
  `AppEntry-16c9c2600ea9f4819e99e24f4bbc9b16.js`.
- API: deployment Railway `8648a646-d7a2-40e5-ad1e-d81c2fe65788`,
  status `SUCCESS`; health HTTP 200.
- Banco: `npm run db:setup` executado dentro do contêiner; schema aplicado com
  sucesso.
- Android: versão `1.1.0`, versionCode `4`, perfil `production-apk`, keystore
  remota de produção. Build EAS
  `818f5c2d-9b9d-4935-b00a-57dd9bf9aaa3`. Enquanto estiver `IN_QUEUE`, manter
  Android `1.0.0` build `3` como versão atual na central. Quando terminar,
  baixar, validar assinatura/SHA-256 e publicar o APK `1.1.0` pela própria
  central ou pelo comando `releases:seed-android`.
- O build `1.1.0`/`4` foi cadastrado antecipadamente na central com o link da
  página oficial do EAS e a indicação de processamento. A web possui um banner
  persistente “NOVA VERSÃO” que abre `Instalar aplicativo`; no app nativo o
  mesmo banner só aparece quando a versão publicada é superior à instalada.
  Web deployment `26001e34.lar-em-dia.pages.dev`, bundle
  `AppEntry-2c4fb1190aac7e3bb031d84f35f6f117.js`; API deployment
  `9fb7b881-9a9f-4cc7-afef-cff18e1ccd57`.
- Pipeline obrigatório publicado e testado em Windows. O teste completo baixou
  um APK EAS concluído para `externals/releases`, calculou SHA-256 e confirmou
  assinatura APK Scheme v2, sem alterar a central (`--no-publish`).
- A versão mobile atual foi elevada para `1.2.0`, versionCode `5`, build EAS
  `a90368fc-86c1-40bf-8682-f23d948d2647`. O build `1.1.0/4` obsoleto foi
  cancelado. O `1.2.0/5` aparece na central como “em processamento”; quando o
  EAS concluir, executar `npm.cmd run release:apk:resume -- --build-id
  a90368fc-86c1-40bf-8682-f23d948d2647`.
- Deploys desta revisão: web `2d357b54.lar-em-dia.pages.dev`; API Railway
  `274fb9c4-ea19-4414-8651-0c373cd7ba71`.
- Um monitor local foi iniciado em segundo plano para concluir automaticamente
  o build `1.2.0/5`. Logs:
  `releases/apk-1.2.0-pipeline.log` e
  `releases/apk-1.2.0-pipeline-error.log`. Ao finalizar, o arquivo deve existir
  como `releases/lar-em-dia-1.2.0-build-5-production.apk` e o comprovante como
  `releases/latest-android-release.json`; a central web será promovida pelo
  próprio pipeline.

## Publicação 1.2.4 de 10/08/2026

Publicada a partir da working tree do `master` (68 arquivos ainda não
commitados no momento do deploy; commitados logo em seguida). Além dos
ajustes desta revisão, subiram features que ainda não tinham ido a
produção: certidão negativa (`clearanceService`/`Clearances`/
`ClearanceVerify`), indicadores de boletos (`BillingAnalytics`), tour de
telas (`FeatureTour`/`useSectionTour`) e o novo ícone do app.

- API: deployment Railway `bcaa769e-a7de-41c3-99ff-aefad9e8d0db`,
  status `SUCCESS`; health HTTP 200.
- Banco: `dist/scripts/setupDatabase.js` executado dentro do contêiner
  (schema.sql copiado para `dist/db` antes, como manda a seção 3).
  Resultado `Schema applied successfully`. O diff do schema tinha +51
  linhas e nenhuma operação destrutiva.
- Web: deployment Cloudflare `043abf53.lar-em-dia.pages.dev`; domínio
  `gestaolaremdia.com` HTTP 200 servindo o bundle
  `AppEntry-1fc7bb2606d9cd7edb28d70482ae40b8.js`, o mesmo gerado no build
  local. Conferido antes de publicar que o bundle contém
  `acoes-production.up.railway.app` e nenhuma ocorrência de
  `localhost:3000`.
- Smoke test: `POST /auth/login` em produção com credencial inexistente
  devolveu HTTP 401 (não 500) e `access-control-allow-origin:
  https://gestaolaremdia.com`, confirmando o caminho API→banco após a
  migração.
- Android: versão `1.2.4`, versionCode `15` (auto-incrementado pelo EAS,
  `appVersionSource: remote` — o `versionCode` do `app.json` é ignorado).
  Build EAS `112e45cf-6de3-4869-87e6-cbc3bec20f0f`, perfil
  `production-apk`, concluído. Arquivo
  `releases/lar-em-dia-1.2.4-build-15-production.apk` (69.449.580 bytes).
  SHA-256:
  `140F9AC037303A531EBCC41BD26FC2392F130751B6C99104FC21009EBD1243FB`.
  Assinatura APK Scheme v2 validada com `apksigner`; um signer RSA de
  2048 bits. O mesmo hash foi conferido em três pontos: artefato do EAS,
  arquivo local e `/data/mobile-releases` no volume do Railway. Central
  com `android 1.2.4 build 15 active=true` como único registro ativo.

  O `versionCode` do `app.json` estava em `1` (menor que o `14` já
  publicado). Isso **não** é problema porque `eas.json` usa
  `appVersionSource: remote` com `autoIncrement`, então o EAS ignora o
  valor local. Não "corrigir" esse número achando que é um bug.

### `releases:seed-android` estoura a memória do contêiner

O pipeline `release:apk:resume` falhou no último passo com
`FATAL ERROR: Reached heap limit Allocation failed`. É o **mesmo**
problema já documentado na seção 3 para `npm run db:setup`: o script
roda via `ts-node`, que compila o projeto inteiro em memória e estoura o
limite do contêiner.

`mobile/scripts/publish-apk.js` chama:

```text
railway ssh ... npm run releases:seed-android -- URL VERSION BUILD SHA256
```

e `releases:seed-android` é `ts-node --files src/scripts/seedAndroidRelease.ts`.

Enquanto o pipeline não for corrigido, todo release Android vai falhar
nesse ponto. O APK, o SHA-256 e a validação de assinatura já terão sido
feitos — só a publicação na central fica pendente. Concluir à mão com a
versão compilada, pegando a URL do artefato e o SHA-256 do log do
pipeline:

```powershell
& "$env:APPDATA\npm\railway.cmd" ssh --service acoes --environment production `
  "node dist/scripts/seedAndroidRelease.js URL_DO_ARTEFATO VERSAO BUILD SHA256"
```

A saída esperada é `Android X.Y.Z build N already exists and was promoted.`
ou a criação do registro. Depois confirmar o SHA-256 do arquivo em
`/data/mobile-releases` e o `active=true` em `mobile_releases`.

A correção definitiva é trocar a chamada em `publish-apk.js` para o
script compilado, do mesmo jeito que a seção 3 já faz com
`setupDatabase.js`.

**Atualização em 13/08/2026 (release 1.2.9):** desta vez o
`releases:seed-android` rodou até o fim pelo `ts-node`, sem estourar a
memória, e o `release:apk:resume` concluiu sozinho — download, validação de
assinatura e publicação na central. Ou seja, a falha **não** é determinística:
depende da memória disponível no contêiner no momento, então o mesmo comando
pode passar numa vez e falhar na seguinte. Não conte com nenhum dos dois
comportamentos. Se falhar, conclua à mão com o script compilado, como descrito
acima; se passar, apenas confirme o SHA-256 no volume e o `active=true`. A
correção definitiva continua valendo, porque trocar `ts-node` pelo script
compilado elimina a variável em vez de torcer por ela.

### Ajustes de código desta revisão

- Comunicados: síndico/subsíndico que também é morador passa a receber os
  próprios avisos gerais e pode se selecionar no envio pessoal. O par
  síndico+morador pode estar em qualquer ordem (um lado em `users.role`,
  o outro em `user_profiles`), por isso as duas origens são consultadas.
- Gestão de débitos: boletos `pending_provider` ("Aguardando Inter")
  deixaram de contar como débito — não há o que o morador pague enquanto
  o banco não confirma o registro. Também saíram do total "Em aberto" do
  painel, onde eram contados duas vezes (já existia o card "Aguardando o
  banco" com os mesmos boletos).

## Publicação 1.2.5 de 10/08/2026

Sem migração de banco: `schema.sql` não mudou desde a 1.2.4, então o passo 3
foi deliberadamente pulado. Rodar `setupDatabase` sem diff de schema é
operação desnecessária em produção.

- Commits publicados: `46c5f4b` (login por usuário/CPF/e-mail, ComboBox de
  unidade, PDF só após registro no banco) e `c4112ab` (regimento restrito ao
  condomínio, rótulos e comboboxes nas telas do admin).
- API: deployment Railway `d7bf5c02-c840-4d96-a448-428d1c644667`,
  status `SUCCESS`; health HTTP 200.
- Web: deployment Cloudflare `9d8f39e4.lar-em-dia.pages.dev`; domínio
  `gestaolaremdia.com` HTTP 200 servindo o bundle
  `AppEntry-d8050149579af746c5f08a829f3de1e7.js`, idêntico ao gerado no build
  local.
- Conferido no bundle antes de publicar: contém
  `acoes-production.up.railway.app`, nenhuma ocorrência de `localhost:3000`,
  e os textos novos das três frentes (login por CPF/e-mail, ComboBox de
  unidade, aviso de boleto aguardando o banco).
- Smoke test: `POST /auth/login` em produção com um CPF inexistente devolveu
  HTTP 401 (não 500) e `access-control-allow-origin: https://gestaolaremdia.com`,
  confirmando que o novo caminho de múltiplos identificadores roda sem erro.
- Android: versão `1.2.5`, versionCode `16`, build EAS
  `433f3c68-5d59-4a31-9c91-4dcc6759b9b8`, perfil `production-apk`, concluído.
  Arquivo `releases/lar-em-dia-1.2.5-build-16-production.apk`
  (69.452.340 bytes). SHA-256:
  `41FBCD2CE694542EEA658A9A685A3CDFCCDEC4FB4FC6EF41AB5AA2BDE5CB905E`,
  conferido em três pontos: artefato do EAS, arquivo local e
  `/data/mobile-releases/d92c94f1-0a66-42b4-b1f0-91cbe5095e57.apk` no volume.
  Assinatura APK Scheme v2 validada, mesmo signer RSA 2048 das versões
  anteriores (chave pública SHA-256 `2dd2dd1a3b0b3024...`).
  O `releases:seed-android` estourou a memória de novo, como previsto na
  seção anterior; concluído com `node dist/scripts/seedAndroidRelease.js`.
- Central: `mobile_releases` tem 1.2.5/16 e 1.2.4/15 ambos com `active=true`.
  Isso é esperado: `GET /mobile-releases/latest` filtra por `active=true` e
  ordena por `published_at desc`, pegando o primeiro de cada plataforma —
  então 1.2.5 é a versão atual e a 1.2.4 fica no histórico, disponível para
  reativação pela própria central. Não é preciso desativar a anterior.

### Cuidado ao conferir strings acentuadas no bundle

Duas vezes um `grep` com `.` no lugar do acento deu falso negativo e passou a
impressão de que a mudança não tinha entrado no bundle. Em UTF-8 um caractere
acentuado ocupa 2 bytes e `.` casa 1 byte só. Ao validar um bundle, procurar
por um trecho **sem acento** da frase, por exemplo
`grep -c 'confirmou o registro deste boleto'` em vez de
`grep -c 'ainda n.o confirmou'`.

## Publicação 1.2.9 de 13/08/2026

Origem: conciliação dos boletos do condomínio Templum contra o relatório do
Banco Inter do período 01/01/2026 a 13/08/2026. Dos 268 boletos do relatório,
259 casaram com a base; as divergências viraram as correções desta versão.

- API: deployment Railway `c5fa59e1-474e-4e81-a947-c6ba702b0795`, status
  `SUCCESS`; health HTTP 200.
- Banco: `dist/scripts/setupDatabase.js` executado dentro do contêiner
  (`schema.sql` copiado para `dist/db` antes, como manda a seção 3).
  Resultado `Schema applied successfully`. Diff de +69 linhas; o único `drop`
  era da constraint `invoice_adjustments_type_check`, recriada na linha
  seguinte com dois valores a mais. Nada destrutivo.
- Web: deployment Cloudflare `e5047592.lar-em-dia.pages.dev`; domínio
  `gestaolaremdia.com` HTTP 200 servindo o bundle
  `AppEntry-2be84c391a9eda3e86cb7ea5a55d2048.js`, idêntico ao gerado no build
  local. Conferido antes de publicar: contém
  `acoes-production.up.railway.app`, nenhuma ocorrência de `localhost:3000`,
  e os textos novos das quatro frentes.
- Smoke test: `POST /auth/login` em produção com usuário inexistente devolveu
  HTTP 401 (não 500) e `access-control-allow-origin: https://gestaolaremdia.com`.
- Android: versão `1.2.9`, versionCode `21`, build EAS
  `a85d1f43-fe81-40e0-9fd0-0e41923f2511`, perfil `production-apk`, concluído.
  Arquivo `releases/lar-em-dia-1.2.9-build-21-production.apk` (69.495.760
  bytes). SHA-256:
  `7252237F36C29CE543984D34FEDF9DE37C10B9138F21F1BF806892987EF48F53`,
  conferido nos três pontos: artefato do EAS, arquivo local e
  `/data/mobile-releases/0a6f95ef-9d2d-4b76-8eec-2ba6824c6036.apk` no volume.
  Assinatura APK Scheme v2 validada, mesmo signer RSA 2048 das versões
  anteriores (chave pública SHA-256 `2dd2dd1a3b0b3024...`).
  `GET /mobile-releases/latest` devolve android 1.2.9/21. Na tabela,
  1.2.9/21 e 1.2.8/20 ficam ambos com `active=true` — esperado, conforme a
  publicação 1.2.5.

### O que mudou

- **Boleto EXPIRADO deixou de ser exibido como "Vencido".** `INTER_STATUS_MAP`
  mapeia `EXPIRADO` para `overdue`, e o morador via "pague este boleto" num
  boleto que o Inter não aceita mais receber. A nova coluna
  `invoices.provider_situation` guarda a situação crua do banco e a tela passa
  a rotular por ela. O backfill promoveu a situação que já estava em
  `invoice_events`: em produção, 19 boletos `EXPIRADO`, 22 `RECEBIDO`,
  13 `A_RECEBER`, 8 `CANCELADO`, 3 `ATRASADO`, 1 `EM_PROCESSAMENTO` e
  1 `FALHA_EMISSAO`.
- **Retirar boleto da dívida, com justificativa obrigatória.**
  `PATCH /invoices/:id/debt-exclusion` (síndico/subsíndico). Um boleto
  expirado pode ter a dívida já quitada por um boleto posterior que
  consolidou o débito — caso real observado: um morador com quatro boletos
  expirados consolidados num quinto de R$ 1.055,52, pago via Pix, continuava
  aparecendo com R$ 1.537,14 em atraso. A retirada sai de Gestão de débitos,
  do painel e dos indicadores, é reversível e grava em `invoice_adjustments`.
- **Boletos do banco sem morador vinculado viraram pendência fixa.** A lista
  já era detectada em `importCharges`, mas só aparecia numa mensagem
  passageira do sync-all — na prática ninguém via. Agora persiste em
  `bank_unmatched_charges` e aparece em Gestão de cobranças. Em Templum eram
  8 boletos (R$ 2.182,40) de três pessoas sem cadastro no condomínio.
- **`pending_provider` não vira mais `overdue`.** `transitionOverdueInvoices`
  marcava como vencido um boleto que o banco ainda não confirmou — sem linha
  digitável nem Pix, o morador não teria como pagar, e ainda recebia push de
  cobrança. Agora só `issued` transiciona.
- **`importCharges` grava `invoice_events`.** Havia 214 boletos pagos sem
  nenhum evento, o que destruía a trilha de conciliação contra o extrato.
- **Gestão de débitos:** filtro por apartamento ou morador (ignora acento),
  chip "somente com débito em aberto", e separação visual entre os cards, que
  antes ficavam colados por falta de `gap` no container.
- **Tour guiado:** deixou de abrir por cima da tela "Entrar como". O efeito de
  autostart não checava `needsProfileSelection`, e como o Stack só monta
  aquela tela, cada passo navegava para uma rota inexistente.

### Guia de expansão bancária atualizado

O que foi construído aqui é **parcialmente** agnóstico a banco, e isso está
registrado na tela do admin geral:

- Agnóstico e reaproveitável: a retirada da dívida (vive em colunas da
  fatura, não consulta provedor), a garantia de que nenhuma rotina que fala
  com o banco escreve nessas colunas, e `bank_unmatched_charges`.
- Preso ao Inter: a detecção de "expirado" compara `provider_situation` com a
  palavra `EXPIRADO`, que é vocabulário do Inter. Em outro banco a mesma
  condição tem outro nome e o boleto impagável voltaria a aparecer como
  "Vencido", inclusive oferecendo pagar via Pix. Precisa virar um mapa por
  provedor antes do segundo banco entrar.

### Limitação conhecida desta revisão

`GET /invoices` re-sincroniza com o Inter todo boleto em aberto a cada
carregamento da tela. Alguns boletos já acumulavam mais de 120 eventos de
sync. É uma chamada à API do banco por boleto por abertura de tela; não foi
tratado aqui e merece tarefa própria.

## Publicação de 17/08/2026 — incidente: trial do Railway expirado

Ao iniciar a validação de deploy, `railway status` mostrava o serviço
`acoes` como `Failed` e o Postgres como `Offline`. `/health` respondia
HTTP 404 `{"message":"Application not found"}` — erro do proxy do Railway
quando não há deployment ativo. Os logs mostravam a API rodando
normalmente até `2026-08-13 23:49:41 -03:00` (mesmo horário do último
deploy `SUCCESS` registrado, `c5fa59e1`, da publicação 1.2.9), recebendo
`SIGTERM` e parando, sem nenhum log novo depois disso — ou seja, a API
ficou fora do ar por **cerca de 4 dias** sem relação com código.

Causa raiz, confirmada ao rodar `railway up`: `Your trial has expired.
Please select a plan to continue using Railway.` Resolvido pelo usuário
selecionando um plano pago no painel do Railway (ação que exige forma de
pagamento — só o usuário podia fazer). Depois disso, o Railway reativou
sozinho o **último container antigo** (deployment `9e008dce`, `SUCCESS`,
mas com o código de antes do trial expirar, sem as mudanças pendentes).

- Commit publicado: `06d1488` — integração Inter por finalidade
  (boleto/extrato) em `condominium_bank_configurations` (nova coluna
  `purpose`, chave primária composta `(condominium_id, purpose)`, migração
  guardada por `do $$ ... end $$` e idempotente), painel de usuários com
  total de unidades/apartamentos e quantas estão com/sem morador, e
  representante da unidade definido automaticamente ao vincular alguém em
  Pessoas (mantendo a opção manual de trocar/remover em Blocos e
  apartamentos).
- API: `railway up --service acoes --environment production` publicou o
  deployment `f4bcab52-0d4c-452f-ae14-2194fe1779ca`, status `SUCCESS`;
  logs de inicialização limpos, sem erros.
- Banco: schema copiado e aplicado dentro do container com
  `dist/scripts/setupDatabase.js` (script compilado, não `ts-node`, como
  manda a seção 3). Resultado `Schema applied successfully`. A troca de
  chave primária de `condominium_bank_configurations` rodou sem erro e é
  idempotente — não precisa rodar de novo em deploys futuros sem mudança
  de schema.
- Web: deployment Cloudflare `28aed3d4.lar-em-dia.pages.dev`; domínio
  `gestaolaremdia.com` HTTP 200 servindo o bundle
  `AppEntry-a76e994a31e1597bd4dcb613f1d5e2f0.js`, o mesmo gerado no build
  local (conferido antes: contém `acoes-production.up.railway.app`,
  nenhuma ocorrência de `localhost:3000`).
- Smoke test: `POST /auth/login` em produção com usuário inexistente
  devolveu HTTP 401 (não 500) e
  `access-control-allow-origin: https://gestaolaremdia.com`.
- Não commitados de propósito (scripts avulsos de desenvolvimento, não
  fazem parte do app): `api/_fixIntegration.js`, `api/create_user.js`,
  `api/migrate.js`. `.wrangler/` (cache local do Wrangler) também ficou de
  fora, sem relação com o deploy.
- Android: autorizado pelo usuário e publicado depois do deploy web. Versão
  do app elevada de `1.2.9` para `1.3.0` em `app.json` (release com
  funcionalidades novas, não só correção). `versionCode` `22`
  auto-incrementado pelo EAS (`appVersionSource: remote`). Build EAS
  `df3630eb-6ff8-4903-902c-fa4756f9440f`, perfil `production-apk`, enviado
  com `npm run release:apk:start` e concluído com `npm run
  release:apk:resume` rodando desacoplado em segundo plano (ficou
  `IN_QUEUE` por ~10 min e `IN_PROGRESS` por mais uns 15 antes de
  `FINISHED` — sem precisar de intervenção manual). Desta vez o
  `releases:seed-android` **não** estourou memória — confirma de novo que a
  falha documentada na publicação 1.2.4 não é determinística.
  Arquivo `releases/lar-em-dia-1.3.0-build-22-production.apk`
  (69.536.656 bytes). SHA-256:
  `7E08C9A0E4E208C14A94CF5C77FE39DB68581C58809ACF49D263DCAD9709C9F5`,
  conferido em três pontos: artefato validado pelo `apksigner` logo após o
  download, arquivo local e `/data/mobile-releases/2d05d58e-174e-4712-bad9-fa77ff6f7efc.apk`
  no volume Railway. Assinatura APK Scheme v2 validada; mesmo signer RSA
  2048 bits das versões anteriores (chave pública SHA-256
  `2dd2dd1a3b0b3024...`). `GET /mobile-releases/latest` não foi conferido
  por aqui (rota autenticada, sem sessão disponível neste ambiente) — o
  comprovante `releases/latest-android-release.json` confirma
  `published: true`.
  Conferido dentro do `.apk` (extraído e grepado o bundle Hermes
  `assets/index.android.bundle`, o mesmo tipo de checagem feita no bundle
  web): contém `acoes-production.up.railway.app`, nenhuma ocorrência de
  `localhost:3000`, e o texto novo do representante automático presente.
- **Pendente de verificação manual** (não feito nesta sessão, requer
  aparelho/emulador Android): instalação do APK, abertura sem crash, login
  e uma chamada autenticada, e conferência visual de versão/ícone. Validar
  antes de divulgar amplamente a nova versão aos moradores.

## Publicação de 18/08/2026 — incidente: passo 3 (migração) pulado, menu vazio para todo mundo

Commit publicado: `8c4f03e` (Conselho Fiscal e homologação da prestação de
contas, Android 1.3.2 build 25). API e web foram publicados, mas o passo 3
deste runbook (aplicar `schema.sql` dentro do container) não foi executado
depois do `railway up` — não há evidência de que tenha rodado nesta sessão,
e o container ficou sem a coluna nova.

Sintoma reportado pelo usuário: tanto a web quanto o app abriam em "Início"
mostrando só "Início" e "Instalar aplicativo" no menu — "Acesso rápido"
vazio, nenhum módulo (Painel, Pessoas, Boletos, Prestação de contas etc.)
para um usuário Subsíndico que antes via o menu completo.

Causa raiz: `api/src/services/featureCatalog.ts` adicionou a chave
`conselho_fiscal` a `FEATURE_KEYS`, e `GET /auth/me`
(`api/src/routes/authRoutes.ts`) monta a query de features com
`` `select ${FEATURE_KEYS.join(', ')} from condominium_features ...` ``. Sem
a coluna nova na tabela, todo `SELECT` falhava com
`column "conselho_fiscal" does not exist` — confirmado nos logs do Railway
(`Unhandled API error`, `routine: 'errorMissingColumn'`). A rota devolvia
erro, e `mobile/src/context/AuthContext.tsx:287` trata qualquer falha de
`/auth/me` fazendo fallback para `condominiumFeatures = {}`. Como
`Home.tsx` e `ResponsiveShell.tsx` só mostram um item de menu quando ele não
tem `feature` ou quando `condominiumFeatures[feature] === true`, um objeto
vazio esconde literalmente tudo que depende de feature — não só em
Templum, em **qualquer condomínio**, web e app, porque os dois consomem a
mesma API.

Diagnóstico feito com consultas somente leitura via
`railway ssh --service acoes --environment production` (script node
temporário usando o `pg` já presente em `/app/node_modules`, apagado depois
de usado): confirmou `condominium_features` sem a coluna `conselho_fiscal`
e os logs reproduzindo o erro em tempo real.

Correção aplicada, com autorização do usuário: rodar o passo 3 já descrito
neste runbook —

```powershell
& "$env:APPDATA\npm\railway.cmd" ssh --service acoes --environment production `
  "mkdir -p dist/db && cp src/db/schema.sql dist/db/schema.sql && node dist/scripts/setupDatabase.js"
```

Resultado: `Schema applied successfully`. Reconferido depois: a coluna
`conselho_fiscal` existe (`false` por padrão, como esperado — feature
opcional, desligada até o admin_geral ativar) e a mesma query que a API usa
roda sem erro.

**Lição para publicações futuras**: quando o commit mexe em
`api/src/db/schema.sql`, o passo 3 (migração) não é opcional mesmo que a
mudança pareça pequena — uma única coluna faltando derruba o menu inteiro
do app pra todo usuário, não só quem usa a feature nova. Vale considerar
uma checagem automática pós-deploy (smoke test que loga com um usuário
sindico/subsindico real e confere se `condominiumFeatures` voltou não-vazio)
em vez de depender de execução manual do passo 3.

## Publicação de 04/09/2026 — correção: "invalid or expired token" na tela de Termos de Uso

Sintoma reportado pelo usuário (clientes reclamando): a tela "Primeiro
Acesso — Leia e aceite os Termos de Uso" (web, `gestaolaremdia.com`) exibia
"invalid or expired token" acima do botão "Aceitar e continuar", bloqueando
o primeiro acesso.

Causa raiz: `mobile/src/context/AuthContext.tsx` fazia sua própria chamada
não protegida a `/auth/refresh` no efeito de montagem do `AuthProvider` (todo
carregamento/reload do app), em paralelo com a renovação já protegida por
mutex em `mobile/src/api/client.ts` (usada no retry automático de 401 de
telas em polling — notificações, tour, features). Quando as duas disparavam
ao mesmo tempo com o mesmo refresh token, o backend
(`api/src/services/authService.ts:134-141`, `validateRefreshSession`) trata
isso como reuso indevido (sinal de token vazado) e revoga **todas** as
sessões do usuário. Dali em diante o access token falha em
`api/src/middleware/auth.ts:16-21` sem conseguir se renovar, e a mensagem
crua `invalid or expired token` chega à tela — de forma permanente, até
logout/login completo.

Correção: unificado o ponto de renovação em `client.ts` (`refreshSession()`,
exportado, único dono do mutex `refreshInFlight`); `AuthContext.tsx` passou a
chamar essa mesma função em vez de manter sua própria implementação
duplicada e sem proteção. Nenhuma mudança de backend foi necessária — a
detecção de reuso em si é uma proteção legítima contra roubo de token; o bug
era a corrida no cliente.

Sem mudança em `api/src/db/schema.sql` — passo 3 (migração) deliberadamente
pulado.

- Web: build local (`npm run build:web` com
  `EXPO_PUBLIC_API_URL=https://acoes-production.up.railway.app`), conferido
  antes de publicar: bundle contém `acoes-production.up.railway.app`, zero
  ocorrências de `localhost:3000`. Deployment Cloudflare
  `bff40b49.lar-em-dia.pages.dev`; domínio `gestaolaremdia.com` HTTP 200
  servindo o mesmo bundle (`AppEntry-df1de9c79ddf758f048653c02d7fea6d.js`).
- API: não republicada — só código do app mudou.
- Smoke test: `POST /auth/login` em produção com usuário inexistente
  devolveu HTTP 401 (não 500) e
  `access-control-allow-origin: https://gestaolaremdia.com`.
- Publicado a partir da working tree, ainda não commitado no momento deste
  registro (aguardando confirmação do usuário para commit/push).
- **Usuários já afetados antes desta correção não são recuperados
  automaticamente** — a sessão deles já foi revogada no banco pelo backend.
  Precisam de um logout/login completo (o próprio botão "Não aceito — sair
  da conta" já resolve).
- Android: mesma classe de bug existe no app nativo (mesmo
  `AuthContext.tsx`), mas não foi o caminho reportado (o print era do
  navegador). Nenhum APK novo publicado nesta revisão — pendente de decisão
  do usuário sobre gerar um build `production-apk` com a mesma correção.
- **Atualização de 06/09/2026**: o commit e o APK Android pendentes acima
  foram concluídos — ver seção seguinte. Se um usuário reportar esse mesmo
  sintoma de novo, **não repita o diagnóstico do zero**: primeiro use a
  ferramenta **Suporte** (só `admin_geral`, tela "Suporte" no app > "Forçar
  logout") em vez de SQL manual — ver seção "Publicação de 06/09/2026"
  abaixo.

## Publicação de 06/09/2026 — cobrança com dois moradores por unidade, visibilidade de boleto para o representante, e conclusão da correção de 04/09

### Responsável financeiro por unidade (inquilino paga, boleto do proprietário)

Caso de uso: unidade alugada onde o inquilino acessa o app e paga o boleto,
mas o titular perante o condomínio (e os dados do boleto — nome/CPF/
endereço) continua sendo o proprietário. A emissão do boleto **não muda**:
ela sempre usa os dados de quem for selecionado como pagador na hora de
gerar a cobrança — o que muda é como o sistema ajuda a escolher essa pessoa
sem deixar a unidade ser cobrada duas vezes.

- `unit_occupancies.is_financial_responsible` (nova coluna, `api/src/db/
  schema.sql`): marca, entre os moradores cadastrados de uma unidade, quem
  deve ser selecionado como pagador. Índice único garante no máximo um
  responsável financeiro ativo por unidade — mesmo padrão de
  `is_representative`, já existente para "representante da unidade".
- `PATCH /units/:id/financial-responsible` (`api/src/routes/unitRoutes.ts`)
  + botão "Definir financeiro" na tela **Blocos e unidades** (mobile) —
  espelha exatamente o `PATCH /units/:id/representative` já existente.
- **Enviar cobranças não deixa mais uma unidade aparecer duas vezes**: em
  `POST /billing/batches/preview` e `POST /billing/batches`
  (`api/src/routes/billingRoutes.ts`), quando dois moradores cobráveis da
  mesma unidade são selecionados, só o responsável financeiro fica válido;
  sem ninguém marcado, a unidade inteira fica de fora com um aviso — nunca
  escolhe "um qualquer" automaticamente (evita boleto duplicado/errado num
  caso que envolve dinheiro real). Mesma trava em
  `POST /billing/batches/:batchId/items` (adicionar pessoa a um lote já
  existente). Tela `BillingSettings.tsx` mostra o total de pessoas
  elegíveis e se há unidade duplicada pendente, com botão para atualizar a
  lista.
- **Visibilidade do boleto para quem não é o titular**: o "representante
  atual" da unidade (`unit_occupancies.is_representative`, mesmo conceito
  de Blocos e unidades) agora vê os boletos da própria unidade em **Gestão
  de cobranças** mesmo quando o responsável financeiro é outro morador —
  ex.: inquilino vendo o boleto emitido no nome do proprietário. Implementado
  em `api/src/routes/invoiceRoutes.ts` (`GET /invoices`, `GET /invoices/:id/
  pix`, `GET /invoices/:id/pdf`) via novo helper `getRepresentedUnitIds` em
  `api/src/services/unitOwnershipService.ts` (espelha o já existente
  `getOwnedUnitIds`). É só leitura — nunca habilita pagar/sincronizar/
  aceitar acordo para quem não é o titular do boleto.

### Conclusão da correção de 04/09/2026 (refresh token)

O fix descrito na seção anterior tinha sido publicado no build web mas
**nunca commitado**. Hoje: commit isolado (`15bbdfd`, só `client.ts` +
`AuthContext.tsx` + este documento — as mudanças de cobrança acima ficaram
de fora desse commit de propósito) e publicado um novo APK Android com a
correção (build 28, versão 1.3.4, `production-apk`).

**Incidente durante a publicação do APK**: `/data` (volume do serviço
`acoes` no Railway, onde ficam os `.apk` de `mobile_releases`) estava 100%
cheio (434M, 7 builds antigos nunca limpos — o script de publicação
(`mobile/scripts/publish-apk.js` → `api/src/scripts/seedAndroidRelease.ts`)
nunca desativa nem apaga builds anteriores). Resolvido apagando os 5 builds
mais antigos de `/data/mobile-releases` via `railway ssh --service acoes
--environment production` e marcando `active=false` nas linhas
correspondentes de `mobile_releases` (mantido o build 27 como fallback). Se
uma publicação de APK falhar de novo com `ENOSPC`, o diagnóstico é este:
`railway ssh --service acoes --environment production -- df -h /data` e
`ls -la /data/mobile-releases` para confirmar, depois limpar os builds mais
antigos (não os mais recentes) antes de tentar `npm run release:apk:resume
-- --build-id <id>` de novo — o build em si não precisa ser refeito, só a
etapa de download+publicação.

### Nova ferramenta: Suporte (admin_geral + síndico/subsíndico)

O caso concreto que motivou tudo isso: um usuário real (JOSE WILLIAM) ficou
preso na tela de Termos com "invalid or expired token" — sessão revogada
pela corrida de refresh token **antes** da correção de 04/09 ir ao ar (a
correção não recupera retroativamente sessões já revogadas). Até hoje, a
única forma de resolver isso era SQL manual direto no banco.

Agora existe `api/src/routes/supportRoutes.ts` (montado em `/support`) +
tela **Suporte** no app (mobile), com ações: Forçar logout (revoga
`refresh_tokens` — resolve exatamente o caso do JOSE WILLIAM), Destravar
login, Resetar senha, Reenviar e-mail de acesso, e Limpar aceite dos Termos
de Uso. Toda ação grava em `audit_log` com o `condominium_id` da pessoa
alvo e `feature='suporte_admin'` — esse valor precisa estar tanto no union
type `AuditFeature` (`api/src/services/auditService.ts`) quanto na
constraint de banco `audit_log_feature_check` (`api/src/db/schema.sql`); os
dois ficaram fora de sincronia uma vez durante o desenvolvimento e o insert
falhou em silêncio (só logou no console) até a constraint ser atualizada —
**passo 3 (migração) é obrigatório para este deploy**, não pode ser pulado
como foi o de 04/09.

**Escopo por papel** (ajustado ainda em 06/09, poucas horas depois da
primeira versão): a primeira versão só liberava `admin_geral`, reaproveitando
`GET /users?condominiumId=X` pra listar as pessoas — só que esse endpoint,
quando quem pergunta é `admin_geral`, filtra propositalmente só
síndico/subsíndico (regra da tela Pessoas, `userRoutes.ts:42`), então o
admin só via 1-2 pessoas por condomínio, nunca moradores. Corrigido com um
endpoint dedicado, `GET /support/people`, que não herda esse filtro. No
mesmo ajuste, `síndico`/`subsíndico` passaram a ter acesso à mesma tela,
mas com o condomínio implícito (sempre o próprio, nunca escolhido) e
restritos a agir só sobre moradores (`proprietario`/`inquilino`) — mesma
divisão de autoridade que `POST /users/reset-password` já usava
(`allowedRoles` por papel de quem age). `admin_geral` continua sendo quem
resolve conta de síndico/subsíndico e casos cross-condomínio.

**Orientação de suporte, daqui pra frente**: se um usuário reportar sessão
travada / "invalid or expired token" / precisar resetar senha ou destravar
login, o caminho é a tela **Suporte** — pelo síndico/subsíndico daquele
condomínio, se possível, senão por `admin_geral`. SQL direto no banco só
deve ser usado se a ferramenta não cobrir o caso.

## Publicação 1.4.0 de 13/09/2026

Publicada a partir da working tree do `master` (ainda não commitada no
momento deste registro — `railway up` sobe o diretório local direto, sem
depender de git push).

- API: `railway up --service acoes --environment production` publicou o
  deployment `b43be1f8-ceba-428e-a9c8-ea68d200ecff`, status `SUCCESS`; logs
  de inicialização limpos.
- Banco: passo 3 executado (`mkdir -p dist/db && cp src/db/schema.sql
  dist/db/schema.sql && node dist/scripts/setupDatabase.js`), resultado
  `Schema applied successfully`. Mudança: nova coluna
  `reservable_spaces.reservation_mode` (`dia_inteiro`/`horario`), idempotente
  e sem operação destrutiva.
- Web: build local (`EXPO_PUBLIC_API_URL=https://acoes-production.up.railway.app
  npx expo export --platform web`), conferido antes de publicar: bundle
  contém `acoes-production.up.railway.app`, zero ocorrências de
  `localhost:3000`. Deployment Cloudflare `c763e3c1.lar-em-dia.pages.dev`;
  domínio `gestaolaremdia.com` HTTP 200 servindo o bundle
  `AppEntry-57f66ca73e49cdb020fc3df18cda297d.js`.
- Smoke test: `POST /auth/login` em produção com usuário inexistente
  devolveu HTTP 401 (não 500) e `access-control-allow-origin:
  https://gestaolaremdia.com`.
- Android: versão `1.4.0`, versionCode `32` (auto-incrementado pelo EAS),
  perfil `production-apk`, pipeline `npm run release:apk` completo sem
  intervenção manual (desta vez `releases:seed-android` **não** estourou
  memória — mesma falha não-determinística documentada nas publicações
  anteriores). Build EAS `915efc97-756f-466a-8ff6-a83f79318fe6`. Arquivo
  `releases/lar-em-dia-1.4.0-build-32-production.apk` (72.682.221 bytes).
  SHA-256: `DE24DE8DC7DAAF9FA355CBF50D4C885BB7E88C83F2A8508C803ED8F6A845F7C4`.
  Assinatura APK Scheme v2 validada com `apksigner`; mesmo signer RSA 2048
  bits das versões anteriores (chave pública SHA-256
  `2dd2dd1a3b0b3024...`). Publicado na central "Instalar aplicativo" via
  `releases:seed-android`.

### O que mudou nesta versão

- **App nativo restrito a moradores.** Síndico/subsíndico/admin_geral não
  conseguem mais ficar com um desses perfis ativo no app Android/iOS — a
  seleção de perfil (`AuthContext.tsx`) filtra pra só
  proprietário/inquilino; se o login não tiver nenhum perfil de morador, uma
  tela nova (`NativeAccessBlocked.tsx`) explica que o acesso de gestão é só
  na versão web. Objetivo: parar de mostrar opções de gestão (síndico/
  subsíndico) na seleção de perfil do app nativo.
- **Reserva de espaços com modo "dia inteiro" ou "horário" por ambiente.**
  Nova coluna `reservable_spaces.reservation_mode`. Síndico/subsíndico
  escolhe o modo ao cadastrar o espaço; morador é guiado automaticamente
  pro fluxo certo (calendário com um único botão "dia inteiro" vs. grade de
  horários de 1h). `POST /space-reservations/reservations` recalcula o
  intervalo no servidor pra `dia_inteiro` (nunca confia no horário que o
  cliente mandar).
- **Guia interno "Integração com Google Drive"** (`admin_geral`, menu
  Plataforma) — não existia nenhuma documentação de como ativar isso por
  condomínio; agora tem passo a passo (compartilhar a pasta com
  `laremdia.condominio@gmail.com` como Editor, colar o link em Condomínios,
  testar, salvar) e os erros mais comuns.
- **Política de Privacidade e Termos ganharam URL pública**
  (`gestaolaremdia.com/legal/privacy` e `/legal/terms`, via
  `LegalDocument: 'legal/:document'` no `linking.config` do
  `AppNavigator.tsx`). Antes só existiam dentro do fluxo autenticado/
  cadastro — sem link direto, uma exigência de publicação na Play Store
  (política de privacidade acessível publicamente) não era atendida.
  Motivado por: usuário quer publicar o app na Play Store.

### Play Store: conta criada pelo usuário em 13/09/2026, AAB já gerado

Usuário criou a conta de desenvolvedor no Google Play Console em
13/09/2026. Ainda **não** foi feita nenhuma ação dentro do Play Console
(criar o app, subir o AAB, preencher ficha/segurança de dados) — nada disso
tem acesso automatizado ainda (sem chave de serviço/EAS Submit configurada),
então são passos manuais do usuário, com esta sessão preparando o material.

- **AAB gerado**: perfil `production` do `eas.json`. Build EAS
  `bec1e5c8-191c-4257-b3a6-fba750790734`, versão `1.4.0`, versionCode `33`
  (auto-incrementado a partir do `32` do APK anterior — mesmo código-fonte,
  formato diferente). Arquivo salvo em
  `releases/lar-em-dia-1.4.0-build-33-production.aab` (51.412.723 bytes).
  SHA-256: `203CF0307D9B6F9DE7FB33787D5910304609C5CF36AC5C3C1D8A76F42C961EAE`.
  Atenção: a URL de artefato do EAS (`expo.dev/artifacts/eas/...`) não é o
  binário direto — o corpo da resposta é uma segunda URL
  (`api.expo.dev/v2/artifacts/eas/...`) que precisa ser buscada de novo pra
  baixar o arquivo de verdade. Isso não afeta a assinatura: é o mesmo
  keystore remoto (Build Credentials `hOI5MMwmV9`) usado no APK.
- **Ficha da loja e formulário de segurança de dados**: rascunho preparado
  como artifact HTML (descrição curta/completa em pt-BR focada no morador,
  já que o app nativo não tem mais telas de gestão; categoria sugerida
  "Estilo de vida", não "Casa e decoração"; tabela de dados coletados
  baseada nas colunas reais de `users`/anexos/`device_tokens`). Publicado
  fora do repositório (artifact Claude), o usuário tem o link salvo na
  conversa.
- **Pendente, só o usuário pode fazer**: dentro do Play Console — criar o
  app, colar a ficha, subir o AAB acima, e configurar o teste fechado
  (mínimo 12 testadores por 14 dias antes de liberar em produção geral,
  exigência do Google pra contas novas).
- **Pendente, esta sessão ajuda quando o usuário pedir**: configurar o EAS
  Submit (precisa de chave de serviço criada em Configuração > Acesso à API
  do Play Console, só depois que o app já existir lá) pra automatizar
  envios futuros em vez de upload manual.

## Publicação de 23/09/2026 — cobrança da plataforma via Pix (Mercado Pago)

Publicada a partir do `master` (commits `12de4e2` e `49bdfd3`, já no remoto).

- API: `railway up` → deployment `94b129a7-cdf5-4395-b1ed-0fb46733083e`, `SUCCESS`.
  O job de boot falhou uma vez com `column ... does not exist` (esperado: a API
  nova sobe antes da migração; o job captura o erro e não gera nada).
- Banco: passo 3 executado logo depois, `Schema applied successfully`. Mudanças
  aditivas em `platform_invoices` (Pix, vencimento, cancelamento/estorno,
  recibo), em `platform_plans` (tipo `included_overage`) e a troca da
  unique `(condominium_id, reference_month)` por um índice único parcial
  (uma fatura ABERTA por condomínio/mês). Faturas antigas ganham vencimento
  retroativo já com os lembretes marcados como enviados (sem e-mail retroativo).
- Web: build com `EXPO_PUBLIC_API_URL` de produção, bundle sem `localhost:3000`;
  Cloudflare Pages `4a7b92f3.lar-em-dia.pages.dev`; `gestaolaremdia.com` 200
  servindo `AppEntry-41a07d302601e8d5df918f6df7bd6425.js`.
- Variáveis novas no Railway (só nomes, nunca valores): `MERCADOPAGO_ACCESS_TOKEN`,
  `MERCADOPAGO_WEBHOOK_SECRET`, `API_PUBLIC_URL`, `PLATFORM_RECEIPT_OWNER_NAME`,
  `PLATFORM_RECEIPT_OWNER_CPF`, `PLATFORM_RECEIPT_OWNER_CITY`.
- Smoke: `/health` 200; webhook com segredo errado 404; `/platform-plans/invoices`
  e `/condominiums/platform-invoice` sem login 401; CORS ok.

### O que mudou
- Fatura da plataforma agora é gerada pelo job diário (9h e no boot) e pelo
  botão "Gerar faturas do mês" do admin geral — não mais no login do síndico.
  Vencimento = geração + 10 dias; Pix (API de Orders `v1/orders`) vale 30 dias.
- Pagamento confirmado por webhook (opcional; tópico `order`, URL
  `/webhooks/mercadopago/<segredo>`, cadastrado no painel do Mercado Pago —
  a API de Orders NÃO aceita `notification_url` no corpo), por reconciliação a
  cada 15 min e pelo botão "Verificar" do painel. Pago = `status=processed` +
  `status_detail=accredited` (vem da documentação; AINDA NÃO validado com um
  pagamento real — conferir no primeiro).
- Painel "Recebimentos da plataforma" (admin geral): verificar, marcar como paga
  (manual), reenviar recibo, gerar Pix, cancelar/corrigir e reemitir (com motivo,
  cancela o Pix no Mercado Pago e avisa o síndico) e estornar (só registra).
- Lembretes de fatura da plataforma (3 dias antes / em atraso) e de boleto de
  morador por e-mail; plano "base + incluídos + excedente" (`included_overage`).

### Pendências conhecidas
- Webhook de produção ainda não cadastrado no painel do Mercado Pago (a
  reconciliação a cada 15 min cobre).
- Os planos Essencial/Intermediário/Completo foram criados só no banco LOCAL:
  cadastrar em produção pela tela "Planos da plataforma".
- Único condomínio com plano em produção (Templum) só começa a ser cobrado em
  2026-10-22.

## Publicação de 26/09/2026 — política de inadimplência, Minhas faturas, recibo em PDF, Android 1.5.0

Publicada a partir da working tree do `master` (NÃO commitada no momento deste
registro — aguardando decisão do usuário sobre commit/push).

- API: `railway up --service acoes --environment production --detach` →
  deployment `e7ca801c-2509-473a-aea6-6fa25e6e5d4b`, `SUCCESS`. Rollback: o
  anterior era `48dea095-c0e8-4f2b-9153-b6574e41f222`. Boot com o erro esperado
  `column i.suspension_clock_from does not exist` (API nova sobe antes da
  migração; o job captura).
- **Banco: passo 3 PENDENTE.** A execução do comando de migração foi bloqueada
  pelo controle de permissões da sessão (shell remoto com escrita em produção)
  e precisa ser rodada pelo usuário ou com a permissão liberada — comando de
  sempre do passo 3. Até lá: geração de faturas da plataforma falha (capturado,
  não gera nada), a tela "Recebimentos" do admin geral dá erro 500 (a listagem
  usa as colunas novas) e a checagem de suspensão falha aberta (ninguém é
  bloqueado). Mudanças do schema, todas aditivas: `platform_invoices.
  suspension_clock_from` (bloco `do $$` que só roda na primeira vez e preenche
  as faturas existentes com greatest(vencimento, data da migração) — o relógio
  de 30 dias começa na publicação), `platform_invoices.overdue_reminder_stage`,
  `condominiums.platform_suspension_extended_until/_extension_note/_extended_by`.
- Web: build com `EXPO_PUBLIC_API_URL` de produção, bundle sem `localhost:3000`;
  Cloudflare Pages `6859d9ea.lar-em-dia.pages.dev`; `gestaolaremdia.com` 200
  servindo `AppEntry-ddfba722d203b7efcc7f8955d3a05939.js` (o mesmo do build local).
- Smoke: `/health` 200; login inválido 401 com `access-control-allow-origin:
  https://gestaolaremdia.com`; `/auth/access-status` e
  `/condominiums/platform-invoices` sem login 401.
- Android: versão `1.5.0` (`app.json`), versionCode 34 (auto-incremento EAS),
  perfil `production-apk`, build EAS `836b6031-8473-49c0-b6d0-6480b32b6c6e`.
  A etapa final do pipeline (`releases:seed-android` via `railway ssh`) cai no
  mesmo bloqueio de permissão da migração: o APK é baixado e validado com
  `--no-publish`, e a publicação na central "Instalar aplicativo" fica com o
  usuário (retomar com `npm run release:apk:resume -- --build-id <id>` com a
  permissão liberada, ou enviar o APK pela própria tela como admin_geral).

### O que mudou
- **Política de inadimplência** (`api/src/services/platformSuspensionService.ts`):
  avisos com 7/15/25 dias de atraso; com 30 dias, síndico/subsíndico ficam
  somente leitura (`middleware/auth.ts`, 403 `PLATFORM_RESTRICTED`) e moradores
  ficam bloqueados em tudo (403 `PLATFORM_SUSPENDED`, cache de 30 s) com uma
  mensagem neutra que orienta procurar a administração do condomínio; o app
  troca tudo pela tela `PlatformSuspended.tsx`. Liberação automática ao pagar
  (a restrição é calculada, não gravada). Admin geral prorroga por 7/15/30 dias
  em Recebimentos. Sem fatura nova enquanto restrito. Qualquer falha na
  checagem LIBERA (lição do incidente de 18/08).
- **Termos de Uso versão `2026-09-26`** (cláusula 8): todos os usuários veem a
  tela de aceite de novo na web; a API ainda aceita a versão `2026-08-04`
  vinda de apps antigos das lojas.
- **Minhas faturas** (web, síndico/subsíndico): histórico e recibo em PDF
  (`GET /condominiums/platform-invoices`, `.../:id/receipt`).
- **Recibo em PDF anexo ao e-mail de recibo** (SMTP e Resend).
- **Pix expirado renovado sozinho** (job de 15 min).
- **CNPJ alfanumérico** aceito no cadastro de pessoas e na cobrança Pix.
- Testes automatizados da cobrança (`npm test` na API, 121 testes).

**Atualização (mesmo dia):** passo 3 executado pelo próprio usuário
(`Schema applied successfully`); confirmado pelo boot do deploy seguinte sem
`errorMissingColumn`. APK 1.5.0 build 34 baixado e validado com `--no-publish`
(`releases/lar-em-dia-1.5.0-build-34-production.apk`, SHA-256
`D1AAF3482363D50482585FBEE1D83EB848312E38FCE23F519D1BBF039BA068A6`, v2, mesma
chave pública `2dd2dd1a3b0b3024…`) — publicação na central ainda pendente.

### Webhook validado por assinatura — publicado no deploy `3f0592e8-28ff-49e4-957a-5406813643bb`
Webhook cadastrado pelo usuário no painel (aplicação "Lar em Dia -
Faturamento", Modo de produção, evento "Order (Mercado Pago)") e
`MERCADOPAGO_WEBHOOK_SIGNATURE_SECRET` criada no Railway. Smoke: assinatura
falsa → 401 no endereço novo e no antigo. **Validado com o "Simular" do painel**
(evento Order): HTTP log do Railway mostra `POST /webhooks/mercadopago => 200`
vindo de `restclient-node`, ou seja, a assinatura real do Mercado Pago bateu; o
handler reconsultou a order e o MP devolveu 400 `invalid_path_param` para o id
fictício (esperado — nada foi confirmado). Atenção para simulações futuras: o
simulador recusa com `1111 - Request failed with status code 403` (sem enviar
nada) quando o Data ID tem formato inválido, como `ORD-TESTE`; um número
simples (`123456`) funciona.
- `POST /webhooks/mercadopago` passou a exigir o cabeçalho `x-signature` do
  Mercado Pago (HMAC-SHA256 de `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`,
  formato do SDK oficial) em vez do segredo na URL. O caminho antigo
  `/webhooks/mercadopago/<qualquer-coisa>` continua aceito, mas o trecho da URL
  é ignorado. Só o `data.id` da query (assinado) é usado; o do corpo não.
- Variável nova no Railway: `MERCADOPAGO_WEBHOOK_SIGNATURE_SECRET` (a
  "assinatura secreta" que o painel mostra ao cadastrar o webhook, tópico
  Order, URL `https://acoes-production.up.railway.app/webhooks/mercadopago`).
  `MERCADOPAGO_WEBHOOK_SECRET` deixou de ser usada e pode ser removida.
- Sem a variável, o webhook recusa tudo (401) e os pagamentos continuam sendo
  confirmados pela reconciliação de 15 min. Conferir no PRIMEIRO pagamento
  real que o webhook respondeu 200 (logs do Railway), já que o formato da
  assinatura não pôde ser testado contra o Mercado Pago de verdade.

## Publicação de 28/09/2026 — sessão do app não cai mais depois de um tempo parado, Android 1.5.1

Commits `f1d183e`, `1b9f228` e `76d6e11` na branch
`feat/cobranca-plataforma-2026-09-26`.

- **Banco ANTES da API** (inverso do passo 3 de sempre): a API nova lê
  `refresh_tokens.replaced_by` em todo `/auth/refresh`; sem a coluna, toda
  renovação falharia (401) e o app novo mandaria todo mundo para o Login. A
  coluna foi criada no contêiner ainda com a API antiga, pelo usuário:
  `railway ssh ... 'node -e ''const {query}=require(`./dist/db`);query(`alter table refresh_tokens add column if not exists replaced_by uuid references refresh_tokens(id) on delete set null`)...'''`
  → `ok`. No PowerShell 5.1, aspas duplas dentro do argumento somem ao
  chegar no bash do contêiner (erro `syntax error near unexpected token`):
  usar aspas simples por fora e crase nas strings do JavaScript.
- API: primeiro `railway up` rodou a partir de `APP COND` (pasta acima do
  repositório) e falhou em `railpack prepare exited with an error` (deploy
  `5476b147`); a partir de `externals` subiu: deployment
  `f724d4b5-9cfa-423b-9da6-27b6af8366f1`, `SUCCESS`, boot limpo. Rollback: o
  anterior era `3f0592e8-28ff-49e4-957a-5406813643bb`.
- Web: `gestaolaremdia.com` servindo `AppEntry-c0cb880a2d381caff56ad5e01c1d2124.js`
  (o mesmo do build local).
- Smoke: `/health` 200, site 200, `/auth/refresh` com token inválido 401.
- Android: versão `1.5.1`, versionCode 36, build EAS
  `d13a62b8-709d-41d9-aa9e-11325c0a17f2`, validado com `--no-publish`
  (`releases/lar-em-dia-1.5.1-build-36-production.apk`, SHA-256
  `5B34D74CE19FF01D18C9AC32096484636121200321DD935178EC7321D2CA7988`, v2,
  mesma chave pública `2dd2dd1a3b0b3024…`). Publicação na central "Instalar
  aplicativo": `npm run release:apk:resume -- --build-id d13a62b8-709d-41d9-aa9e-11325c0a17f2`
  (usa `railway ssh`) ou envio do APK pela tela como admin_geral.

### O que mudou
- **Menu e "Acesso rápido" vazios após 15 min em segundo plano** (app): o
  `AuthContext` guardava o access token de quando o app abriu, e o `/auth/me`
  das funcionalidades (fetch direto) dava 401 com ele vencido; a falha virava
  `condominiumFeatures = {}` e escondia tudo — mesma assinatura do incidente
  de 18/08, mas sem erro no servidor. Agora `client.ts` avisa o contexto a
  cada renovação (`onSessionRefreshed`), o `/auth/me` passa por `apiRequest` e
  uma falha passageira mantém as funcionalidades já carregadas.
- **Sessão encerrada no servidor** (401 no `/auth/refresh`): o app volta ao
  Login com "Sua sessão expirou. Entre novamente." em vez de ficar "logado"
  com todas as telas falhando. Rede fora ou 5xx não desloga.
- **Resposta de renovação perdida não derruba mais tudo** (API): cada rotação
  grava a sessão substituta em `replaced_by`. Reapresentar o token anterior
  enquanto a substituta nunca renovou (celular perdeu a resposta) descarta a
  substituta e rotaciona de novo; se a substituta já seguiu adiante, é reuso
  real e todas as sessões caem, como antes. Sessão revogada por logout não
  derruba mais as outras (sair no navegador não tira o celular).
- Cabeçalho da tela Comunicação não espreme mais o título em celular.

## Publicação de 30/09/2026 — extrato bancário obrigatório na prestação de contas

Commits `39df5e9`, `5134dde` e `529b0c9` na branch
`feat/cobranca-plataforma-2026-09-26` (API + web; o Android 1.6.1 ficou
pendente porque a cota gratuita de builds Android do EAS acabou em 30/09 e
renova em 01/10).

- **Banco ANTES da API** (mesmo motivo de 28/09): a API nova consulta
  `accountability_report_statements` em toda listagem/abertura de prestação de
  contas; sem a tabela, a tela quebraria para todos os condomínios. A tabela
  foi criada **pelo usuário no painel do Railway** (Postgres → Data → Query),
  colando o `create table if not exists accountability_report_statements (...)`
  do `schema.sql`. Motivo: o `railway ssh ... node -e` com escrita no banco foi
  barrado pelo classificador do Claude Code ("Remote Shell Writes"), mesmo com
  a regra `Bash(railway.cmd ssh:*)` no `settings.local.json`. Para migrações
  futuras feitas por IA, o caminho que funciona é pedir ao usuário para rodar
  o SQL no painel.
- API: `railway up` a partir de `externals` → deployment
  `5a420362-d8d1-4983-97f4-42a813eea5a2`, `SUCCESS`, boot limpo, sem erros no
  log. Rollback: o anterior era `f724d4b5-9cfa-423b-9da6-27b6af8366f1`.
- Web: deploy `https://a19f39d3.lar-em-dia.pages.dev`;
  `gestaolaremdia.com` servindo `AppEntry-9e421729814ebefa9720d0340b5b785d.js`
  (o mesmo do build local, com a URL de produção e sem `localhost`).
- Smoke: `/health` 200, site 200, CORS 204,
  `/accountability/:id/statement` sem token 401.

### O que mudou
- **Extrato bancário do mês obrigatório** para salvar uma prestação de contas
  nova. No formulário: "Buscar extrato do banco" (PDF do Inter para o mês,
  enviado junto ao salvar; barra extrato de outro mês) ou "Anexar arquivo do
  extrato" (PDF/JPG/PNG/WEBP até 10 MB). A obrigatoriedade é aplicada na tela;
  a API aceita criar sem extrato porque o arquivo sobe logo após a criação.
- `POST/GET/DELETE /accountability/:id/statement`. O extrato é visível **só**
  para síndico, subsíndico e Conselho Fiscal 1/2 (os assentos da
  homologação). Os demais moradores recebem 403 e nem recebem os campos
  `has_statement`/`statement_*`. Guardado inline ou no Google Drive do
  condomínio, como os recibos.
- Prestações antigas sem extrato aparecem no histórico como "Extrato bancário
  pendente".
- O Conselho Fiscal no **app nativo** só vê o painel do extrato a partir da
  build 1.6.1 (código JS já no commit, mas não há OTA para o runtime 1.6.1
  antes da build existir).

## Publicação de 30/09/2026 (2) — limpeza automática de APKs no volume

Commits `5509bd9` e `f641c78`. Só a API (o web não mudou).

- **Motivo**: o volume `acoes-volume` (`/data`, 434 MB) estava em 79%, com 5
  APKs de ~70 MB em `/data/mobile-releases`. Nada apagava os builds antigos:
  foi o mesmo problema do ENOSPC de 13/09. A próxima publicação passaria de 90%.
- **Agora**: `api/src/services/mobileReleaseStorage.ts` mantém só os **2 APKs
  mais recentes**. A versão ativa mais nova sempre fica. As linhas e os
  arquivos das versões antigas são apagados, e APKs órfãos com mais de 1 h
  também. Roda ao publicar APK (tela de admin e `seedAndroidRelease`) e a cada
  subida da API. **Não é mais preciso limpar `/data` na mão.**
- **Primeiro deploy (`9a2ecf0c`) falhou na limpeza**: o update que zerava
  `file_path` violou `mobile_releases_check` (toda linha precisa de arquivo ou
  link externo), depois de já ter apagado o APK da 1.3.4 build 29. A central
  continuou servindo a 1.5.1. Corrigido em `f641c78` (apaga a linha) e
  validado contra o Postgres local antes de republicar.
- **Deploy final**: `0b6117f6-a967-4281-98f1-100397bf9521`, `SUCCESS`. Log
  `Removed 2 old APK file(s), freed 133 MB`; `/data` em **32%** (133 MB). Em
  `mobile_releases` ficaram só a 1.5.1 build 36 e a 1.4.0 build 32, as duas
  ativas e com arquivo. `/health` 200.
- **APK menor**: `mobile/plugins/withAndroidAbis.js` + `ANDROID_ABIS` nos
  perfis `preview` e `production-apk` compilam só `armeabi-v7a,arm64-v8a`,
  sem x86/x86_64. Vale a partir do próximo APK. O AAB (`production`) segue
  com as 4 arquiteturas.

## Publicação de 03/10/2026 — senha visível, texto do WhatsApp e novo nada consta

Commits `c9ac958`, `4843145`, `613077c`, `94722ed` e `98221b2`. API e web.
Sem mudança em `api/src/db/schema.sql` desde `78d9b63` (já aplicado em
02/10), então o passo 3 não foi necessário.

- API: `railway up` a partir de `externals` → deployment
  `f08150dc-e2c3-4d46-bbdd-4cf8e4b0d9a1`, `SUCCESS`, boot limpo.
  Nova dependência: `qrcode`, usada no QR code do PDF.
- Web: deploy `https://594c51d8.lar-em-dia.pages.dev`; `gestaolaremdia.com`
  servindo `AppEntry-e3e5bd1e11ab91e4111253d381ec5d11.js`.
- Smoke: `/health` 200, site 200, `/verificar/X` 200,
  `/clearances/verify/<código inexistente>` 404, como esperado.
- Android: AAB 1.6.3 (versionCode 43) gerado no EAS com a correção de senha.
  Falta enviar à Play Console.

### O que mudou
- Campos de nova senha (primeiro acesso e recuperação): o texto não tinha cor,
  e no Android com tema escuro as bolinhas ficavam brancas sobre fundo branco.
  Agora há `PasswordInput` com Mostrar/Ocultar e cor padrão no `TextInput` base.
- Comunicado de débito por WhatsApp em tom cordial: primeiro nome, meses por
  extenso (Agosto-2026) e pedido de comprovante.
- Nada consta: texto de "Declaração de quitação de débitos condominiais",
  menção ao subsíndico "no exercício das atribuições de Síndico(a)", sem linha
  de assinatura, com QR code para `/verificar/CÓDIGO` e datas no fuso de
  São Paulo. O hash não mudou, então os códigos já emitidos continuam válidos.

## Publicação de 05/10/2026 — acordo judicial, editar acordo, regimento em PDF, Android 1.7.0

Commits `e0fb778` a `b2062ef`. API, web e AAB.

- Banco (passo 3, rodado pelo usuário no painel do Railway antes da API):
  `debt_agreements.paid_before_cents` e `discount_cents`, e a tabela
  `regulation_documents`.
- API: `railway up` a partir de `externals` → deployment
  `7f844bd2-40fe-48c6-8839-ca19b7c37c54`, `SUCCESS`, boot limpo. Durante o dia
  houve deploys intermediários (`602de183`, `2a15af62`, `91884657`).
- Web: deploy `https://edc6c95f.lar-em-dia.pages.dev`; `gestaolaremdia.com`
  servindo `AppEntry-bbe5536ee029733a9f37e8d3b78053d7.js`.
- Smoke: `/health` 200, site 200, `/regulation-articles/document/info` sem
  token 401 (rota nova existe).
- Android: AAB 1.7.0 (versionCode 44), build EAS
  `ac7a3885-79cf-468d-91f8-da3f3bfb5fc0`.

### O editor de consultas do Railway acrescenta `LIMIT`

Colar um bloco `do $$ ... $$` ou vários comandos de uma vez em Postgres → Data
→ Query falha com `syntax error at or near "LIMIT"`. Rodar um comando por vez
e sem ponto e vírgula no final. Por isso o bloco `do $$` de `discount_cents`
em `schema.sql` foi aplicado em produção como cinco comandos simples (add
column, update, set default, set not null).

### O que mudou
- Acordo judicial (débito antigo com `negotiation_type='judicial'`) dispensa o
  aceite do responsável: o síndico confere as parcelas e emite direto. Acordo
  comum continua exigindo aceite. O "Gerar boletos" virou "Conferir valores e
  boletos" para todos os acordos.
- Editar acordo: dívida original − valor pago até o momento − redução
  negociada = valor em aberto. Com boleto emitido o valor em aberto fica
  travado. A dívida original só é editável no acordo de débito antigo.
- Gestão de cobranças: débito antigo (`invoice_type='legacy'`) não é mais
  listado; filtro de mês virou seletor de mês/ano (`MonthPicker`).
- Botões que emitem boleto no banco usam a variante `attention` (âmbar).
  Histórico de competências com status em português.
- Regimento: PDF por condomínio, exclusão de artigo nunca usado e tela
  "Regimento interno" em modo leitura para proprietário e inquilino (rota
  `Regulation`, presente no app nativo).

### Pendências conhecidas
- Painel financeiro e Análise de cobranças ainda contam o débito antigo como
  boleto em aberto.
- Troca de banco: boletos não guardam de qual configuração bancária vieram, o
  PDF do boleto não é armazenado e o vínculo "a partir de um período" apaga
  boletos anteriores. Proposta discutida em 05/10, ainda não implementada.

## Publicação de 21/10/2026 — novo Início, Boletos e menu; Android 1.7.3

Branch `feat/ui-redesign-2026-10-21` (commits `75be094`, `e84a6f4`, `dbf9e43`), sobre
`feat/cobranca-plataforma-2026-09-26` — os commits de 18–19/10 dessa base foram
publicados junto, com autorização do usuário.

- Web: deployment Cloudflare `27f4b132.lar-em-dia.pages.dev`, bundle
  `AppEntry-4e48ee06254908c31c0807cbf03b0e3d.js`; `gestaolaremdia.com` e `/login`
  HTTP 200, login sem erro de JS em 1440 e 390 px.
- API: **não publicada** — `railway up` respondeu "Deploys have been paused
  temporarily" (pausa do Railway) e depois "Unauthorized" (sessão da CLI expirou).
  Produção segue no deployment `8950a46a-c7c1-4f08-b71c-e576557d6cc1` (19/10),
  compatível com a web nova (nenhum endpoint novo). Pendente: `railway login`,
  `railway up` e o passo 3 (schema de 18–19/10, só aditivo).
- Android: AAB 1.7.3 (versionCode 47), build EAS
  `4aaf87eb-263b-40db-a8d3-aab72058a21b`, FINISHED. Envio à Play Store pelo
  usuário. `blockedPermissions` de READ_MEDIA_* mantido.
- Web (mesmo dia, commit `33a04bf`): gráfico "Arrecadação por mês" do Início do
  síndico virou barra empilhada pago (verde) / em aberto no prazo (azul) / vencido
  (vermelho). Deployment `f484b3e9.lar-em-dia.pages.dev`, bundle
  `AppEntry-4604f411c6bf994b115e6706ecdb2f51.js`, servido em `gestaolaremdia.com`.
  Só web — não exige versão nova do app.
- Aviso de nova versão do app: a primeira versão (commit `d564aaa`, versão
  informada à mão pelo admin_geral em "Versões do app", com tabela
  `app_store_versions`) foi **desfeita** a pedido do usuário — ele quer que o
  app descubra sozinho. A tabela nunca chegou à produção (a API não foi
  publicada nesse intervalo). Substituída por `mobile/src/ui/AppUpdateNotice.tsx`,
  sem API nem configuração: Android pergunta ao Google Play
  (`expo-in-app-updates@0.12.0`, In-App Updates; só funciona em app instalado
  pela Play Store) e iPhone consulta `itunes.apple.com/lookup?bundleId=...`
  (começa a funcionar quando o app estiver na App Store). "Agora não" adia por
  3 dias a mesma versão. Exige binário novo (módulo nativo).

## Publicação de 23/10/2026 — nada consta só com confirmação; Android 1.7.5

Commits `aa0e69a` (correção) e `4675b07` (versão 1.7.5), branch
`feat/ui-redesign-2026-10-21`.

- Relato do usuário: "ao entrar em Nada consta já solicita ao síndico e
  subsíndico". Não reproduzido: o código só faz o POST no clique e a produção
  tinha 6 pedidos, cada aviso "Nada consta solicitado" casando com um pedido.
  Blindagem: o botão abre confirmação antes do POST e fica desabilitado com
  pedido pendente; a API devolve 409 se já há pedido `pending` do morador (sem
  novo aviso aos gestores).
- API: `railway up` a partir de `externals` → deployment
  `c21ee594-0a93-499d-911c-1dc2479154fc`, `SUCCESS`. Substituiu o de 19/10, então
  levou junto as mudanças de 18–22/10. Schema de 18–19/10 conferido (leitura):
  colunas `is_financial_responsible`/`is_representative` e tabela
  `pill_questions` já existiam — passo 3 não necessário.
- Web: deployment Cloudflare `cfa0ce4f.lar-em-dia.pages.dev`, bundle
  `AppEntry-7ae5214f0d8b0806b390f1dd008c8ebc.js`, servido em `gestaolaremdia.com`.
- Android: AAB 1.7.5 (versionCode 49), build EAS `b150931b-956d-4ab0-b1c6-46bccd773f85`, FINISHED.
- Mesmo dia, commit `644f8b4`: e-mails da fatura da plataforma (fatura, Pix
  renovado, lembretes, cancelamento, recibo) vão só para `condominiums.email`,
  não mais para síndico/subsíndico (avisos no app e push seguem para eles).
  API: deployment `d88411df-99e5-4bc2-8663-36d3e9d66fba`, `SUCCESS`. Na
  publicação, o Residencial Progresso estava sem e-mail cadastrado — fica sem
  e-mail de fatura até cadastrar. O pagador do Pix no Mercado Pago continua
  sendo o primeiro gestor com e-mail.

## Publicação de 24/10/2026 — segurança (sessões, origem das ações, toque fantasma); Android 1.7.6

Commits `ec80a96` (código) e `24fe093` (versão 1.7.6).

- Motivo: o usuário (proprietário) viu um nada consta e uma ocorrência
  ("Barulho", texto = o próprio CPF) que não enviou. Investigação (leitura):
  mesma conta e sessões dele, sem sinal de terceiro. Causa provável: no
  react-native-web o onPress dispara com qualquer `click` do navegador, e no
  celular o click cai no botão que ficou sob o dedo depois que o teclado/a
  sugestão de autofill some. Reproduzido no Chrome headless com toque (CDP):
  sem trava o click chega ao botão; com `mobile/src/ui/ghostClickGuard.ts`, não.
- Sessões: produção tinha `JWT_REFRESH_EXPIRES_IN` ≈ 100 anos (41 sessões ativas
  só do usuário). Agora o prazo é fixo em `SESSION_POLICY` (authService): 14 dias
  sem uso / 60 dias no total; admin_geral 12 h / 7 dias. A variável não é mais
  lida (pode ser apagada no Railway). Biometria 90 dias.
- Banco: delta aplicado via `railway ssh` + script node (o setupDatabase do
  contêiner usa o schema.sql DA VERSÃO PUBLICADA — não serve para schema novo
  antes do deploy). 92 sessões ativas tiveram expires_at trazido para 14 dias.
  Novas: `refresh_tokens.session_started_at/ip_address/user_agent`,
  `request_log` (toda escrita autenticada, 180 dias), `audit_log.ip_address/user_agent`.
- API: deployment `41d1221c-386e-4e20-97f6-e97a950aba94`, `SUCCESS`; health 200,
  `nosniff`/`DENY` presentes, `POST ?token=` recusado (401).
- Web: deployment Cloudflare `af5e4128.lar-em-dia.pages.dev`, bundle
  `AppEntry-3e0578af9ed71f6cd88cd06c72c57fce.js`. Login testado no Chrome headless
  com o bundle real (mouse, toque e Enter) com a API interceptada.
- Android: AAB 1.7.6, build EAS `374f3e02-c42c-4914-ace4-e5425d4af3ca`.
- Pendente (decisão do usuário): senha inicial previsível (síndico = 6 primeiros
  dígitos do CPF; morador = unidade + 4 do CPF), em `passwordRuleService.ts`.
  Em 24/10, 4 proprietários ainda estavam com a senha inicial.
- Android 1.7.6 = versionCode 50, FINISHED (superado pelo 1.7.7 abaixo).

## Publicação de 24/10/2026 (tarde) — desempenho; Android 1.7.7

Commits `bca476f` (código) e `8f13bd8` (versão 1.7.7).

- Diagnóstico (pg_stat_user_tables, leitura): banco 86 MB, cache hit 99,95%,
  1 conexão. Nada urgente no volume atual; os problemas eram de crescimento:
  - `GET /invoices` (e `GET /agreements`) consultava no Inter TODOS os boletos
    em aberto a cada abertura da tela, e cada consulta gravava a resposta
    inteira em `invoice_events` mesmo sem mudança (11.292 linhas, 5.474 só nos
    últimos 7 dias). Agora: só boletos não conferidos há 5 min, 5 por vez, e o
    evento só é gravado quando status/situação mudam.
  - Índices que faltavam (lista no fim do schema.sql, "Índices de desempenho").
  - `refresh_tokens` cresce a cada renovação (15 min): o job diário apaga as
    substituídas há mais de 30 dias.
  - App/web: Início consultava a cada 30 s os mesmos contadores do menu sem
    exibi-los (removido); o menu usa `services/attention.ts` (uma consulta
    compartilhada, endpoint leve `GET /reports/unread-count`) e todo polling
    pula a rodada com a aba escondida ou o app em segundo plano.
- Banco: índices criados via `railway ssh` + script (todos < 100 ms).
- API: deployment `9d03d594-7cfd-4dc2-8034-8d9bc9bcd81b`, `SUCCESS`.
- Web: deployment `7dc54a95.lar-em-dia.pages.dev`, bundle
  `AppEntry-a61eba222f54483358612960a0710c07.js` (login testado no Chrome headless).
- Android: AAB 1.7.7, build EAS `11258703-e5be-4a43-bba1-bfce2b8d46dc`.
- Para o futuro: anexos da prestação de contas ficam dentro do Postgres quando
  o condomínio não usa Google Drive (22 arquivos = 52 MB, 60% do banco). As
  listagens não leem o conteúdo, então não pesa hoje — mas é o que mais vai
  crescer o banco e os backups.
- Android 1.7.7 = versionCode 51, FINISHED.

## 24/10/2026 (tarde, 2) — Google Drive obrigatório na prestação de contas

Commit `389d2ab`. API `c5bf2341-e255-408d-b259-facb9ac97267` SUCCESS; web
`57ab3b42.lar-em-dia.pages.dev`. Sem binário novo (telas só da web).

- Decisão do usuário: prestação de contas sempre no Drive do condomínio.
  Anexo de despesa e extrato sem pasta configurada → 400 (DRIVE_REQUIRED_MESSAGE).
- `driveMigrationService`: move para o Drive o que está em `content`
  (accountability_expense_attachments e accountability_report_statements), um
  por vez, confere o tamanho no Drive e só então zera `content`. Dispara ao
  salvar a pasta (PATCH /condominiums/:id), no job diário e em
  POST /condominiums/:id/google-drive/migrate ("Mover arquivos", admin geral).
- Situação em 24/10: Templum com 22 anexos (50 MB) no banco e SEM pasta; o
  Progresso também sem pasta. Nada foi apagado — a limpeza acontece quando a
  pasta do Templum for salva. Depois, o espaço volta a ser reutilizado pelo
  autovacuum (para devolver ao disco: `vacuum full accountability_expense_attachments`).
- Ficaram fora (ainda aceitam guardar no banco): anexos de ocorrência e o PDF
  do regimento (58 kB no Templum).
- Atualização (mesmo dia, commits `86a2cb0` e `3735380`, API
  `3b1edf62-6749-4eb9-90c3-a31dfe7ab52a`, web `2e870d87.lar-em-dia.pages.dev`):
  "Testar pasta" passou a testar o link digitado (antes só a pasta salva). Pasta
  do Templum salva → 22 anexos + regimento migrados; 0 arquivos no banco.
  `vacuum full accountability_expense_attachments`: banco de 86 MB → 34 MB.
  Drive obrigatório estendido ao PDF do regimento e aos anexos de ocorrência
  (morador vê mensagem própria). `JWT_REFRESH_EXPIRES_IN` apagada do Railway
  (`JWT_ACCESS_EXPIRES_IN` = 15m, mantida). Pix da fatura da plataforma: pagador
  = condomínio (e-mail, nome, CNPJ); sem e-mail no cadastro, o primeiro gestor.
- Landing (commits `132a810`, `7f611f4`): seção "Segurança e privacidade · LGPD"
  com 8 pilares e painel LGPD em abas (sem "Com quem" e sem FAQ na página, a
  pedido do usuário); Lari com assunto "Segurança e LGPD" e respostas diretas;
  dados atualizados (Nada consta, Android, gestaolaremdia.com, sem assembleia);
  Política de Privacidade com operadores nominados, registro de IP/aparelho por
  6 meses e papéis controlador/operador (no app nativo só na próxima versão).
  Conteúdo em `mobile/src/content/landingContent.ts`. Web `34f7619a.lar-em-dia.pages.dev`,
  bundle `AppEntry-a98a2d6b44062d47843a31c67f758fc8.js`. Pendente com o usuário:
  rodapé diz "Lar em Dia Tecnologia Ltda." (recibo é de pessoa física).
- Landing, 25/10/2026 (commits `d7389f4`, `59eb3a2`): minijogo "Plantão do
  Síndico" (`mobile/public/plantao-do-sindico.html`, aberto por
  `mobile/src/ui/GameLauncher.tsx`). Convite no centro da tela 12s após abrir,
  uma vez por visita (sessionStorage) e só sem o aviso de cookies; botão fixo
  "Jogue 60s" e item "Jogue" no menu abrem o modal. Fim do jogo: "Falar com a
  equipe" fecha o modal e rola até o formulário (postMessage `ldg`/`contact`) ou
  e-mail. Eventos GA: `game_invite_shown`, `game_open`, `game_contact`. Pages
  serve o jogo em `/plantao-do-sindico` (308 a partir do `.html`). Corrigido
  também: a rolagem até as seções mede a posição na hora (as pílulas chegavam
  depois e o "Solicitar demonstração" parava antes do formulário). Web
  `2f9320a1.lar-em-dia.pages.dev`, bundle `AppEntry-23f6e84b19b9cf3093e1366442eb1e36.js`.
- Boleto EXPIRADO no Inter: conferido 1x/dia na abertura da lista (os demais
  em aberto, a cada 5 min). Pagos/cancelados nunca são consultados e seguem
  aparecendo na lista normalmente.
  Envio à Play Store pelo usuário.

## Publicação de 29/10/2026 — acordo nunca é rompido automaticamente

Commit `9123065`.

- Motivo: os dois acordos de produção (B17E8DDB, 3F886771) apareceram como
  rompidos. O `GET /agreements` rompia sozinho o acordo com taxa nova vencida
  após o aceite; em 21/10 18:39 as taxas de outubro (venc. 20/10) ainda não
  estavam confirmadas pelo Inter (uma paga em dia, outra com 1 dia de atraso).
  Restaurados para `active` pelo usuário no painel do Railway.
- Agora: atraso de taxa/parcela só gera alerta (`overdue_alerts`); rompimento
  só pelo síndico/subsíndico em `POST /agreements/:id/breach`, com motivo e
  confirmação na tela, aviso ao responsável e auditoria.
- Nada consta "fantasma" relatado no mesmo dia: era o pedido pendente de 24/10
  13:44, vindo do Android nativo, na mesma sessão/IP das ações do próprio
  usuário. Nenhum pedido novo desde então; nenhuma escrita estranha de morador
  no `request_log`.
- API: deployment `e7201747-60ce-4432-b998-7077f03cadbd`, `SUCCESS`; health 200,
  `/breach` sem token 401.
- Web: deployment `4e9ad13e.lar-em-dia.pages.dev`, bundle
  `AppEntry-cb2deffc397f8ce7e8c38225e0efb5ba.js`, servido em `gestaolaremdia.com`.
- Android: sem versão nova (regra está na API). O alerta de atraso na tela do
  morador entra na próxima versão da loja.

## Publicação de 29/10/2026 (2) — débito em acordo fora da inadimplência; recusar nada consta

Commit `cb64b29`.

- Painel financeiro e Pendências (`GET /invoices/dashboard/summary`): débito
  incluído em acordo `accepted`/`active`/`at_risk` sai de vencidos, em aberto e
  da lista de inadimplência; novo bucket `inAgreement` ("Negociado em acordo").
  Conferido em produção (leitura), 10/2026: vencidos R$ 993,84 (4) e em acordo
  R$ 4.350,00 (2: Josemar e Paulo).
- Nada consta: `POST /clearances/:id/refuse` (síndico/subsíndico, motivo
  obrigatório, só pedido `pending`), aviso ao morador e auditoria; tela com
  botão "Recusar", modal de motivo e confirmação.
- API: deployment `1636f86a-b8ea-4003-a956-48b608904cc9`, `SUCCESS`; health 200,
  `/refuse` sem token 401.
- Web: deployment `50eb6427.lar-em-dia.pages.dev`, bundle
  `AppEntry-f87f0d570413b25c510ab4b8162c3e29.js`, servido em `gestaolaremdia.com`.
- Android: sem versão nova.

## Publicação de 29/10/2026 (3 e 4) — painel e Comunicação

- Commit `f832a6b`: "Ver lista" da Cobrança no Início abre o painel em "Todo o
  histórico" (a pendência conta vencidos de todos os meses) e a Inadimplência
  mostra os meses de referência vencidos de cada morador (`overdueMonths`).
  Caso que motivou: boleto 01/2026 da Andreia (APTO-301) não retirado da dívida
  junto com 02–05/2026 em 19/08. API `8f497c83-…`, web `f18684f8.lar-em-dia.pages.dev`.
- Commit `9f7e5ce`: Comunicação com abas Comunicados/Automáticos/Recebidos,
  cards compactos, busca, paginação de 10 e compositor recolhido; exclusão
  lógica de aviso por síndico/subsíndico (`DELETE /notifications/:id`).
  Schema (rodado pelo usuário no painel do Railway): `notifications.source`
  (padrão 'system'; POST /notifications grava 'manual'), `deleted_at`,
  `deleted_by`; backfill por título: 13 manuais, 292 automáticos.
  API `052ed2ee-e306-489d-aa36-69fa4e8ff907` SUCCESS (health 200, DELETE sem
  token 401); web `d65a559e.lar-em-dia.pages.dev`, bundle
  `AppEntry-250d4837d73fce84ba0f57e9ad38c1c5.js`.
- Android: sem versão nova. Cards compactos para o morador entram na próxima
  versão da loja; a exclusão já vale para o 1.7.7 (filtro na API).

## 2026-11-03 — Gestão de débitos mais rápida; Início recarrega ao voltar

- Commit `d3dd889`: `GET /agreements` espera a conferência das parcelas no
  Inter por até 1,5 s (31 parcelas em aberto = 7 rodadas de chamadas ao banco
  travavam a tela); depois responde com `bankSyncPending` e a conferência segue
  em segundo plano (uma por condomínio). Quitação automática roda depois da
  conferência. Debts.tsx recarrega sozinho enquanto `bankSyncPending`.
  ManagerHome recarrega a cada foco e a cada 5 min (card de Pendências mostrava
  boleto da NEFALIA já pago em 01/11). Consultas SQL da tela: < 10 ms.
- API `19703e83-8f87-4b61-b2da-ff8fb24eb128` SUCCESS (/agreements sem token
  401); web `b06d794d.lar-em-dia.pages.dev`.
- Android: sem versão nova (o 1.7.8 já se beneficia; só não tem a recarga
  automática após a conferência).

## Publicação de 12/11/2026 — "Ver como este usuário" e aviso de boletos do morador

- Commit `9bcb446`. Origem: inquilina Patrícia (APTO-408, Templum) marcada
  como responsável financeira em 12/11 não via boletos. Diagnóstico (leitura):
  os 11 boletos da unidade estão no nome do proprietário (pagador na emissão);
  o boleto fica com quem foi o pagador na geração. Proprietário vê todos os da
  unidade (unit_ownerships); representante que mora também.
- Aviso na tela Boletos (`residentNotice` em `GET /invoices`): explica ao
  morador os boletos da unidade emitidos em nome de outra pessoa.
- Suporte > "Ver como este usuário" (só admin_geral, só web, só moradores,
  motivo obrigatório, 30 min, sem refresh). Token marcado com `viewAs`: o
  middleware recusa toda escrita (`VIEW_AS_READ_ONLY`), exceto
  `POST /auth/view-as/end`. Não grava request_log em nome da pessoa; rastro em
  `view_as_sessions` + audit_log (`view_as_start`/`view_as_end`).
- API `ad886861-ecce-4e4d-a11a-d78787a3e305` SUCCESS. Passo 3 executado
  (`Schema applied successfully`; `view_as_sessions` com 10 colunas).
- Web `db845bd4.lar-em-dia.pages.dev`; domínio servindo
  `AppEntry-c11c85f1cede1acb312e645138d1a43e.js` (contém a URL de produção,
  zero `localhost:3000`, textos novos presentes).
- Smoke: /health 200; login inexistente 401 com CORS do domínio; rotas novas
  sem token 401.
- Android: sem versão nova. O aviso de boletos só aparece no app nativo na
  próxima versão; pela web já aparece.

## Publicação de 12/11/2026 (tarde) — fim da senha inicial calculada

- Commit `caf7e56`. Senha inicial/reset deixam de ser calculadas do CPF
  (apto + 4 dígitos; síndico = 6 dígitos). `credentialService`: com e-mail,
  link de uso único (`password_reset_tokens`, 72 h); sem e-mail ou envio
  falho, senha temporária aleatória `XXX-XXX-XXX` exibida uma vez ao gestor.
  Login recusa temporária vencida (`TEMPORARY_PASSWORD_EXPIRED`). Regras da
  senha nova em `passwordPolicyService`. Bloqueio por conta em
  `login_failures` (antes em memória). E-mail "Sua senha foi alterada".
- **Ordem do deploy importa:** o login novo lê
  `users.temporary_password_expires_at`. Os comandos aditivos (coluna,
  carência, tabela) foram aplicados ANTES do `railway up`; depois, o passo 3
  completo. Fazer o contrário derruba o login de todos até a migração.
- Carência: 4 contas (proprietários sem e-mail, nunca entraram) ficaram com
  prazo de 7 dias; depois disso o síndico gera senha temporária no Suporte.
- API `add34201-526c-42b2-b499-8fb5a528d7b5` SUCCESS; passo 3
  `Schema applied successfully`. Web `8eb62277.lar-em-dia.pages.dev`, bundle
  `AppEntry-dccda66be5e399afd5f7342438f0d9eb.js` (URL de produção, zero
  `localhost:3000`, textos novos, nenhum texto da regra antiga).
- Smoke: /health 200; login inexistente 401 com CORS e registrado em
  `login_failures`; reset com token falso 400.
- Testado antes em API local (3001, banco fictício): 30 checagens E2E do
  fluxo + bloqueio 5×401/429. Envio real de e-mail com link não testado.
- Android: sem versão nova; a regra vale pela API, só os textos das telas de
  senha mudam na próxima versão.

## Publicação de 18/12/2026 — taxa de reserva, horário por intervalo e Portaria

- Commit `db74c24` (fast-forward `d19d157..db74c24` no master). Migração
  avulsa `api/src/db/migration_2026-12-18_taxa_reserva_portaria.sql` rodada
  pelo usuário no painel do Railway (Database > Query) ANTES do push. O painel
  pede "Tem certeza? ação destrutiva" por causa dos `drop constraint`: são só
  as regras recriadas com a lista ampliada, nenhum dado é apagado.
- API: deploy Railway `78cc1743` SUCCESS, log de inicialização sem erros.
- Web: Cloudflare `e46e1081.lar-em-dia.pages.dev`; gestaolaremdia.com com o
  bundle novo, API de produção, sem `localhost`.
- Android 1.8.1: pendente (EAS, rodado pelo usuário).
- Lição: o schema.sql recria `invoices_invoice_type_check` em 3 pontos; todos
  precisam da lista completa, senão a migração quebra assim que existe um
  boleto do tipo novo.

## Backup do banco (GitHub Actions -> Cloudflare R2)

O plano do Railway não faz backup. `.github/workflows/db-backup.yml` roda
todo dia às 03:00 (Brasília): `pg_dump` (cliente 18) -> confere as tabelas ->
criptografa com GPG (AES256) -> envia a `s3://<bucket>/daily/` no R2 ->
apaga os de mais de 30 dias. Rodar na mão: GitHub > Actions > "Backup diário
do banco" > Run workflow.

Segredos no GitHub (Settings > Secrets and variables > Actions):
`DATABASE_PUBLIC_URL`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `BACKUP_PASSPHRASE`. A senha
`BACKUP_PASSPHRASE` também precisa estar guardada FORA do GitHub (gerenciador
de senhas): sem ela nenhum backup pode ser aberto.

Restaurar (primeiro num banco de teste, nunca direto em produção):

```bash
# 1. Baixar o arquivo .gpg no painel do R2 (bucket > daily/)
gpg --decrypt --output backup.dump laremdia-AAAA-MM-DD_HHMMZ.dump.gpg
# 2. Conferir o conteúdo
pg_restore --list backup.dump | head
# 3. Restaurar num banco vazio (cliente pg_restore 18)
pg_restore --no-owner --no-privileges --dbname "postgres://usuario:senha@host:porta/banco_vazio" backup.dump
```

Para voltar produção a um backup: restaurar num banco novo, conferir e só
então apontar a API (DATABASE_URL no Railway) para ele, ou restaurar por cima
com `--clean --if-exists` sabendo que tudo após o backup será perdido.

## Espaço do banco (Railway, plano sem upgrade)

Em 18/12/2026: painel 189 MB de 476,8 MB, mas os dados reais eram 40 MB. O
resto é espaço fixo do Postgres: WAL (64 MB), bancos internos (`postgres`,
`template0`, `template1`, ~23 MB) e arquivos internos. Não havia replication
slot parado. Consultas de diagnóstico (só leitura), no Database > Query (com
o tradutor do navegador DESLIGADO, senão os nomes das tabelas aparecem
traduzidos):

```sql
-- maiores tabelas
select c.relname, pg_size_pretty(pg_total_relation_size(c.oid)), c.reltuples::bigint, s.n_dead_tup
from pg_class c join pg_namespace n on n.oid = c.relnamespace
left join pg_stat_user_tables s on s.relid = c.oid
where n.nspname = 'public' and c.relkind = 'r'
order by pg_total_relation_size(c.oid) desc limit 15;
-- bancos, WAL e slots
select datname, pg_size_pretty(pg_database_size(datname)) from pg_database;
select pg_size_pretty(sum(size)) from pg_ls_waldir();
select slot_name, active from pg_replication_slots;
```

Medidas:
- `invoice_events` (era 24 MB, maior tabela): eventos novos guardam só o
  resumo (`summarizeInterEvent`); a rotina diária resume os com mais de 30
  dias. Para o arquivo da tabela encolher de fato, rodar uma vez depois do
  deploy: `vacuum full invoice_events;` (segundos, trava só essa tabela).
- WAL: banco pequeno não precisa de `max_wal_size = 1GB` /
  `min_wal_size = 80MB`. Ajuste (rodar UM comando por vez, fora de transação):
  `alter system set min_wal_size = '32MB';`,
  `alter system set max_wal_size = '256MB';`, `select pg_reload_conf();`,
  `checkpoint;`. Desfazer: `alter system reset min_wal_size;`,
  `alter system reset max_wal_size;`, `select pg_reload_conf();`.
