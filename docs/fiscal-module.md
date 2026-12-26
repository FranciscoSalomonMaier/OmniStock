# Módulo fiscal

## Resumo atual (FISCAL 1 a 8, dezembro de 2026)

O Omni usa o **faturador nativo do Mercado Livre**: quem emite, cancela e corrige notas é o marketplace (automaticamente no Full ou pelo painel do vendedor). O Omni **só lê**: consulta a nota de cada pedido, guarda o XML autorizado com segurança e mostra tudo nas telas de pedido e de notas. Não há certificado digital, emissão, cancelamento ou carta de correção no Omni. Shopee, Amazon e Magalu aparecem como "indisponível" até ganharem provedor próprio.

Fluxo:

1. Pedido importado (webhook ou sincronização). Snapshots fiscais dos itens ficam congelados assim que existe nota (FISCAL 2).
2. A fila `fiscal-sync` consulta `GET /users/{seller}/invoices/orders/{order}`: por ação manual, pelo outbox de faturamento ou pela reconciliação periódica (só em contas com faturador declarado `ENABLED`) (FISCAL 5).
3. A nota vira um `fiscal_documents` vinculado ao pedido; a situação nunca regride (`AUTHORIZED` só vira `CANCELED`).
4. Nota autorizada agenda `FETCH_XML`: o XML é validado contra a chave, criptografado e guardado fora de pastas públicas (FISCAL 6).
5. Telas: seção Fiscal do pedido, Fiscal > Notas fiscais e Fiscal > Marketplaces (FISCAL 7).

Rotas novas (todas com JWT, `X-Company-Id` e permissão fiscal):

| Rota | Permissão | Uso |
|---|---|---|
| `GET /fiscal/channels`, `GET /fiscal/channels/:connectionId` | `fiscal.channels.read` | Faturador declarado e capacidades por conta |
| `PUT /fiscal/channels/:connectionId` | `fiscal.channels.manage` | Declarar faturador (justificativa e `expectedVersion`) |
| `GET /fiscal/marketplace-products` | `fiscal.products.read` | Dados fiscais faltando nos produtos anunciados |
| `GET /fiscal/documents` | `fiscal.documents.read` | Lista de notas com filtros |
| `GET /fiscal/orders/:orderId` | `fiscal.documents.read` | Situação fiscal do pedido, documentos, eventos, capacidades |
| `POST /fiscal/orders/:orderId/sync` | `fiscal.documents.sync` | Consulta manual (somente leitura; 1 a cada 10 s) |
| `GET /fiscal/documents/:documentId/xml` | `fiscal.documents.download_xml` | Download autenticado do XML |

Padrões das permissões novas: ADMIN, MANAGER e BILLING têm todas; SUPPORT e VIEWER só as de leitura (`*.read`); STOCKIST nenhuma. `download_xml` não é leitura, porque o XML traz dados do comprador.

Variáveis de ambiente novas (todas opcionais): `FISCAL_SYNC_ENABLED` (padrão `true`), `FISCAL_SYNC_CRON` (padrão `*/15 * * * *`), `FISCAL_STORAGE_DIR` (padrão: `UPLOAD_DIR`), `FISCAL_ISSUANCE_ENABLED` (padrão `false`; ver "Emissão pelo Omni"). O XML usa a chave `MARKETPLACE_TOKEN_ENCRYPTION_KEY`, que já existe.

### Testes

- Unitários: `cd api && npm test` (inclui as travas de segurança em `src/fiscal/fiscal-safety.spec.ts`: o código fiscal só chama métodos de leitura do cliente do Mercado Livre, o cliente não tem escrita em notas, só consulta e XML estão implementados, logs não levam chave/XML/token e `download_xml` não é dado a papéis de leitura).
- Integração (PostgreSQL e Redis locais descartáveis): `cd api && npm run build && TEST_DATABASE_URL=postgres://usuario:senha@localhost:5432/postgres npm run test:integration`. Entre as suítes estão `fiscal`, `fiscal-channels`, `fiscal-documents`, `fiscal-xml`, `fiscal-issuance`, `fiscal-issue` e `order-fiscal-data`. Cada suíte cria e apaga o próprio banco; hosts que não são locais são recusados.
- CI: `.github/workflows/integration.yml` roda essas suítes em pull requests e em pushes na `Fiscal-module`, com Postgres 16 e Redis 7 como serviços. Não publica nada e não usa segredos. O workflow de deploy não foi alterado.
- Fora da lista: `test/products/barcodes.integration.cjs` já falha na `main` ("Cadastre kits pelo cadastro específico de kits."), sem relação com o módulo fiscal.
- O frontend não tem testes automatizados; as telas fiscais foram conferidas com Playwright e API simulada.

### Plano consolidado para produção (não executado)

Migrations fiscais novas, todas aditivas: `1800000001200-CreateFiscalChannelSettings`, `1800000001300-AddWaitingMarketplaceFiscalStatus` e `1800000001400-CreateFiscalDocuments`. Nenhuma roda sozinha no deploy.

1. Conferir na VPS: `MARKETPLACE_TOKEN_ENCRYPTION_KEY` definida e o volume `uploads` gravável pelo usuário `node` (UID 1000).
2. Backup manual antes: `systemctl start omni-backup` e conferir que terminou com sucesso (o backup não autoriza nada por si só).
3. Publicar a API (merge na `main`, que dispara o deploy) e rodar `./deploy/compose.sh --profile tools run --rm migrate`.
4. Conferir `GET /api/health`, `GET /api/fiscal/channels` e um pedido em `GET /api/fiscal/orders/:id`.
5. Ativar aos poucos: declarar o faturador `ENABLED` em uma conta e acompanhar os eventos fiscais antes das demais. Para desligar as consultas automáticas, `FISCAL_SYNC_ENABLED=false`.
6. Rollback: voltar a imagem anterior da API. Só se necessário, rodar os `down` de `1400`, `1300` e `1200` nessa ordem, depois de exportar `fiscal_documents`, `fiscal_document_events` e `fiscal_channel_settings`. Os arquivos em `uploads/fiscal/` podem ficar.

### FISCAL 9 — homologação controlada (plano, não executado)

Plano completo: [Omni — Plano de homologação controlada do módulo fiscal](https://claude.ai/artifact/NVdzakRCgNjWPizu4W8iYc). Resumo: uma conta real do Mercado Livre, só leitura, em quatro fases com autorização separada (publicar desligado; consultas manuais de 5 pedidos de referência; reconciliação automática nessa conta por 48 h; demais contas uma a uma). Consultas de acompanhamento somente leitura em [`fiscal-homologation.sql`](fiscal-homologation.sql).

Ajustes feitos antes da fase 0:

- **H1, ambiente da SEFAZ.** `fiscal_documents.environment` (`PRODUCTION`, `HOMOLOGATION`, `UNKNOWN`; coluna na migration `1400`, que ainda não rodou em produção) vem de `attributes.environment_type` e, quando ausente, do `tpAmb` do XML. Nota de homologação é guardada, mas nunca projeta `AUTHORIZED` no pedido. Se o pedido já tinha sido projetado (ambiente descoberto depois, pela consulta ou pelo XML), a projeção é retirada explicitamente: pedido volta a `WAITING_MARKETPLACE`, com evento `HOMOLOGATION_WITHDRAWN` e linha no histórico do pedido. XML cujo `tpAmb` contradiz o ambiente informado pelo marketplace é recusado (`XML_INVALID`). As telas mostram "Homologação (sem valor fiscal)".
- **H2, desligar de verdade.** Com `FISCAL_SYNC_ENABLED=false`, a API remove o agendamento `scheduled-fiscal-sync` do Redis ao iniciar.

---

## Etapa 15 — cadastros fiscais (histórico)

Implementação cadastral, sem emissão. Consulta de fontes: **15/10/2026**.

## Diagnóstico e compatibilidade

Antes desta etapa, `companies` já tinha `document` (CNPJ), razão social, nome fantasia, e-mail e telefone. `products` já tinha `ncm`, `cest`, `default_cfop`, `merchandise_origin` e `unit_of_measure`. `order_customers`, `order_addresses` e `order_fiscal_data` armazenam dados importados do destinatário/pedido. Não existia endereço cadastral reutilizável de estabelecimento, perfil fiscal versionado ou catálogo de permissões efetivas: a autorização era por `CompanyRole`.

Nenhuma coluna anterior é removida. A migration copia exatamente NCM, CEST, CFOP, origem e unidade **comercial** dos produtos existentes para a primeira versão de perfil fiscal. Não deduz unidade tributável, fator, CST/CSOSN, tributo ou classificação de kit. Valores legados potencialmente incorretos permanecem preservados e sujeitos à revisão. Empresas não são convertidas automaticamente em estabelecimentos, pois faltam endereço, CRT e inscrições confiáveis.

O perfil fiscal versionado é a fonte do novo módulo. Os campos básicos antigos continuam sendo compatibilidade do cadastro/importação e não são sincronizados automaticamente: alterações posteriores nos campos antigos não aprovam nem alteram perfis fiscais. A interface identifica a seção antiga como legado. Novos produtos podem ser cadastrados sem perfil; sua preparação fiscal é feita depois de salvar o produto. Não se alteram pedidos, composição de kits, reservas, saldos ou snapshots históricos.

## Estrutura e migration

`1800000000300-CreateFiscalModule.ts`, com `synchronize: false`:

- `fiscal_addresses`: endereço brasileiro cadastral, CEP, município/UF e país com código NF-e separado; versões de endereço são preservadas ao editar estabelecimento.
- `fiscal_establishments`: matriz/filiais, CNPJ numérico ou alfanumérico normalizado, inscrições, CRT explícito, situação e revisão. CNPJ único na estrutura fiscal; índice parcial assegura um único padrão **ativo** por empresa.
- `fiscal_document_settings`: modelo 55, ambiente, série, próximo número, versão de número e estado ativo. Identidade da sequência imutável: crie outra configuração para outro ambiente/série. Unique também sobre sequências inativas para não reiniciar uma identidade existente.
- `product_fiscal_profiles`: versões, vigência `[início, fim)`, classificações, unidades, fator e alíquotas. Restrição PostgreSQL `EXCLUDE USING gist` evita sobreposição de perfis ativos. Usa extensão PostgreSQL `btree_gist` (permissão de instalação necessária; não é removida no rollback por poder ser compartilhada).
- `product_tax_rules`: escopo por empresa/estabelecimento/produto/tributo/operação/destinatário/UF, prioridade, vigência e campos tributários extensíveis. `tax_type` é um código extensível, não enum de banco.
- `fiscal_audit_logs`: antes/depois, ação, responsável, motivo, correlação e data. Trigger impede UPDATE/DELETE inclusive pelo repositório comum; migração de rollback remove a tabela explicitamente.
- `fiscal_permission_overrides`: concessões/bloqueios por usuário, empresa e permissão, vinculadas à associação da empresa.

FKs compostas impedem relacionar endereço, produto ou estabelecimento de outra empresa. Todas as consultas de registros usam empresa + ID. Operações de escrita serializam por lock da empresa em transação; assim, definição de padrão, revisão, versões e detecção de regras conflitantes são atômicas. Para regras, a sobreposição também considera escopos genéricos (destinatário ANY e UFs não especificadas); prioridades diferentes são permitidas. A garantia para escopos genéricos depende do serviço transacional, não de escritas SQL administrativas que o contornem.

## Vigência, revisão e histórico

Perfis de produto e regras tributárias usam `valid_from`, `valid_until`, `active`, `version` e `timestamptz`. Nova versão fecha a anterior no início informado; se o início coincidir, inativa a anterior. Não é permitido substituir implicitamente uma versão futura com um início anterior ao dela. Perfis anteriores permanecem consultáveis; regras anteriores ficam na listagem e nos logs. Edições de regras retornam **um novo ID**.

Estabelecimentos têm versão e histórico por auditoria, sem agendamento futuro de suas alterações. Sequências têm versão cadastral e `number_version`, sem períodos de vigência sobrepostos: a identidade é única. Não há exclusão física pelos endpoints.

Revisão: `NOT_REVIEWED` → `PENDING_REVIEW` → `APPROVED` ou `REJECTED`. Aprovar/rejeitar exige referência do contador e observação; grava usuário e data. Alteração relevante cria versão não revisada ou invalida aprovação do estabelecimento. As versões anteriores conservam sua revisão. Aprovação representa registro da análise do responsável, nunca garantia de conformidade fiscal.

`FiscalSnapshot` define o contrato futuro com empresa, data da operação e IDs/versões/dados de estabelecimento, produtos e regras. Nenhum snapshot é adicionado retroativamente aos pedidos. O futuro emissor precisará resolver os dados vigentes na data da operação e congelá-los no documento, sem ler cadastros mutáveis para reproduzir notas anteriores.

## Numeração e ambientes

Séries de aplicativo do contribuinte emitente CNPJ: **0–889**. Próximo número inteiro **1–999999999**. Emissão normal (`1`); não se habilitam contingências nesta etapa. Homologação e produção são identidades independentes. Configurações nascem inativas e produção exige confirmação explícita tanto no cadastro quanto na ativação.

Mudança do próximo número tem endpoint exclusivo, permissão especial, justificativa de pelo menos cinco caracteres e `expectedVersion`. Dois pedidos concorrentes com a mesma versão não podem ambos alterar a sequência: o segundo recebe 409. Redução também exige `allowDecrease: true`, sempre com permissão especial e auditoria.

`FiscalNumberReservationService` / `ReservedFiscalNumber` são contratos. O provider atual **recusa a reserva com 501**, sem consumir nem simular número. O lock e controle de versão já protegem a administração da sequência; a política futura de reserva para emissões terá de adicionar reservas duráveis, idempotência, concorrência, rollback e inutilização legalmente corretos. Não se incrementa número ao consultar prontidão, salvar produto ou receber pedido.

## Validações e limites fiscais

- CNPJ: 14 posições, normalização e DV módulo 11, incluindo alfanumérico (ASCII menos 48), sem consulta cadastral externa. A coluna antiga da empresa é preservada.
- IE: contribuinte exige inscrição não ISENTO; isento permite vazio/ISENTO. A aplicabilidade legal e DV por UF não são inferidos. Indicações são cadastrais e deverão ser mapeadas conforme o contexto no futuro XML.
- Endereço: CEP de oito dígitos; UF válida e prefixo do código IBGE de sete dígitos compatível. **Não há catálogo completo de municípios instalado**: existência e vigência são conferências pendentes. País usa código de quatro dígitos da NF-e, diferente do ISO usado pelos endereços importados de pedidos.
- NCM oito dígitos; CEST opcional de sete; CFOP quatro dígitos iniciando em 1/2/3 (entrada) ou 5/6/7 (saída). Regras verificam direção da operação. O CFOP é configurado nas regras da operação, não no cadastro do produto. Não se deduz aplicabilidade de CEST a partir do NCM.
- CST ICMS, CSOSN, CST IPI/PIS/COFINS e origem usam domínios explícitos; CST ICMS é separado da origem. CST e CSOSN são excludentes. CRT 1/4 usa CSOSN, CRT 2/3 usa CST ICMS; particularidades de operação/MEI continuam sujeitas à tabela/regra oficial e análise contábil. Nenhum código é escolhido automaticamente.
- Unidades distintas, até seis caracteres, fator positivo `numeric(18,6)`. Percentuais em `numeric(7,4)`, intervalo técnico 0–100. Alíquota por quantidade em `numeric(18,6)`, não negativa. API exige strings decimais, rejeitando números binários e escala excedida; PostgreSQL retorna strings. Não há cálculo tributário com Number.
- IBS/CBS: CST (3), classificação (6) e alíquotas opcionais; IS tem código e alíquota opcionais. **Formato não valida existência, vigência ou combinação nas tabelas dinâmicas oficiais.** Não há obrigatoriedade geral nem alíquota presumida da reforma.
- Dados legados não passam por limpeza destrutiva. Nenhum cadastro comum é bloqueado por pendência fiscal.

`FiscalReadinessService` retorna `ready`, `errors`, `warnings`, categorias e códigos. `ready` significa apenas ausência dos impedimentos técnicos **cobertos por esta etapa**. Endereço/códigos oficiais e particularidades fiscais não verificadas aparecem como avisos, não como validação concluída. Empresa verifica cadastro, endereço, revisão e sequência; produto verifica perfil vigente, classificação/unidades, regime do estabelecimento padrão e revisão; pedido agrega estabelecimento/itens comerciais/destinatário/endereço e vínculos ausentes. Não percorre os componentes do kit para criar tributação. Validação de pedido é preliminar sobre cadastros atuais; não substitui resolução histórica/snapshot ou análise de CFOP para destinatário/finalidade.

## Endpoints

Prefixo `/api`, JWT e `X-Company-Id` validado contra associação ativa real do usuário:

| Recurso | Operações |
|---|---|
| `/fiscal` | GET visão geral |
| `/fiscal/permissions` | GET permissões efetivas do usuário |
| `/fiscal/establishments` | GET paginado, POST |
| `/fiscal/establishments/:id` | GET, PATCH |
| `/fiscal/establishments/:id/set-default` | POST |
| `/fiscal/establishments/:id/submit-review`, `/approve` | POST (approve recebe APPROVED ou REJECTED) |
| `/fiscal/document-settings` | GET paginado, POST |
| `/fiscal/document-settings/:id` | PATCH sem alteração arbitrária de número |
| `/fiscal/document-settings/:id/activate`, `/deactivate`, `/change-next-number` | POST |
| `/products/:productId/fiscal-profile` | GET histórico, PUT nova versão |
| `/products/:productId/fiscal-profile/submit-review`, `/approve` | POST sobre perfil vigente |
| `/fiscal/tax-rules` | GET paginado, POST |
| `/fiscal/tax-rules/:id` | GET, PATCH nova versão |
| `/fiscal/tax-rules/:id/activate`, `/deactivate`, `/submit-review`, `/approve` | POST |
| `/fiscal/readiness/company/:establishmentId`, `/product/:productId`, `/order/:orderId` | GET |
| `/fiscal/issuance` | GET paginado: vendas pagas fora do Full sem nota (só dados do Omni) |
| `/fiscal/orders/:orderId/issuance-check` | POST: confere no Mercado Livre se o pedido pode ter nota (só leitura) |
| `/fiscal/orders/:orderId/issue` | POST: pede a emissão real da nota (desligado por padrão) |
| `/fiscal/channels/:connectionId/issuance` | PUT: liga ou desliga a emissão na conta, com justificativa |
| `/fiscal/audit` | GET paginado, somente leitura |

Swagger: `/api/docs`, tag Fiscal, DTOs e operações documentados. Listagens usam `page`, `limit` (até 100), `productId` e `fiscalEstablishmentId` quando aplicáveis. Pipe global rejeita campos inesperados; IDs usam ParseUUIDPipe. Rate limit global existente continua ativo. Erros de banco fiscal são sanitizados; log contém evento/código, nunca conteúdo de documento ou credenciais. Não configure DB_LOGGING em produção para registrar parâmetros fiscais indiscriminadamente.

## Permissões efetivas

`fiscal.establishments.read/manage`, `fiscal.document_settings.read/manage/change_number`, `fiscal.products.read/manage`, `fiscal.tax_rules.read/manage`, `fiscal.review.submit/approve`, `fiscal.audit.read`, e desde as FISCAL 4 a 6: `fiscal.channels.read/manage`, `fiscal.documents.read/sync/download_xml`, `fiscal.documents.issue` (só ADMIN por padrão).

| Papel | Padrão |
|---|---|
| ADMIN | Todas |
| MANAGER / BILLING | Leitura e gestão, envio à revisão; sem aprovação nem alteração manual de número |
| STOCKIST | Apenas leitura fiscal de produto |
| SUPPORT / VIEWER | Leitura (`*.read`); sem consulta manual nem download de XML |

Overrides em `fiscal_permission_overrides` prevalecem até sobre ADMIN: negação explícita bloqueia. Não há endpoint de autoatribuição de permissões. Provisionamento deve ser feito por administração autorizada do banco, com permissão válida do catálogo e associação existente. A interface consulta o endpoint de permissões, mas a proteção é sempre repetida pelo backend. Auditoria fiscal tem leitura restrita e imutabilidade no banco.

## Interface

Menu Fiscal: visão geral, estabelecimentos, configuração NF-e, regras, prontidão e auditoria. Estabelecimento tem seções identificação, inscrições, regime, endereço e situação; configuração NF-e e revisão ficam nas respectivas telas/ações. Edição do produto contém perfil fiscal próprio, alíquotas, reforma, vigência, histórico e revisão. Verde #237447, cartões brancos, bordas e badges; homologação destacada. Campos aceitam valores normalizados ou formatos visuais indicados (CNPJ/CEP); não há máscara rígida que apague letras do CNPJ. Erros nativos próximos ao campo e erros de API no ErrorDialog existente. Estados de carga, vazio e erro; confirmações para mudança relevante, produção e redução de número.

Listas auxiliares de seleção carregam até 100 produtos/estabelecimentos; catálogos maiores precisam de busca/paginação dedicada futuramente. Visão geral verifica produtos individualmente; otimizar para catálogos grandes antes de uso em grande escala. Não há teste visual automatizado de navegador nesta entrega.

## Fontes primárias consultadas e rastreabilidade

Consulta em **15/10/2026**; não se utilizaram blogs como fonte normativa. Alguns downloads do Portal Nacional retornaram loop de redirecionamento; as referências abaixo foram localizadas pelo conteúdo oficial indexado. A consulta complementar ao índice oficial da SVRS identificou revisões mais recentes (registradas abaixo). **Os documentos integrais e todas as combinações das tabelas da reforma não foram certificados nesta implementação.** Por isso não se embutiu tabela dinâmica nem se ativou motor de regras/emissão com alegação de vigência normativa completa.

| Fonte / URL | Documento / versão identificada | Vigência e uso nesta etapa |
|---|---|---|
| [Portal NF-e — MOC](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=J+I+v4eN00E%3D) | MOC 7.0, Anexo I, leiaute/regras; série B07, número B08 e campos tributários | Base estrutural, complementada por NT posteriores; não é fonte única suficiente para emissão em 2026. Série de aplicativo contribuinte CNPJ 000–889; número 1–999999999. |
| [Portal NF-e — NT MEI](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=kIiniiSkpKc%3D) | NT 2024.001, CRT=4; índice oficial identifica v1.10 em 17/06/2024 | Suporta identificação explícita de MEI; não automatiza enquadramento tributário por operação. |
| [Portal NF-e — reforma](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=bBbBVKSai3U%3D) | NT 2025.002-RTC, IBS/CBS/IS | Base da separação CST/cClassTrib e campos futuros. Última versão integral e cronograma não certificados nesta consulta; revisar antes de integrar emissão. |
| [Portal NF-e — IT](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=ljFBKt0aLks%3D) e [índice de tabelas](https://hom.nfe.fazenda.gov.br/portal/listaConteudo.aspx?AspxAutoDetectCookieSupport=1&tipoConteudo=%2FNJarYc9nus%3D) | IT 2025.002 v1.40 identificada; índice oficial também referencia tabelas do IT v1.60 | Tabelas são versionadas/dinâmicas; não importadas nem assumidas como vigentes. Implementação só de formato e armazenamento opcional. |
| [Receita Federal](https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/acoes-e-programas/programas-e-atividades/cnpj-alfanumerico) e [manual DV](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/documentos-tecnicos/cnpj) | CNPJ alfanumérico; manual DV publicado em 05/11/2024 | Implantação a partir de julho/2026; coexistência com numéricos, 12 posições alfanuméricas + 2 DVs. Não é consulta de situação cadastral. |
| [IBGE](https://www.ibge.gov.br/explica/codigos-dos-municipios.php) | Tabela de códigos municipais (7 posições; prefixo da UF) | Verificação estrutural UF/prefixo. Cadastro completo e vigência municipal não foram importados. |
| [CONFAZ](https://www.confaz.fazenda.gov.br/legislacao/convenios/2018/CV142_18) | Convênio ICMS 142/18, texto consolidado e alterações indicadas na página | Referência para CEST/ST; aplicabilidade depende de produto/operação/UF. Nenhum CEST é escolhido por NCM. |
| [Receita — Classificação fiscal](https://www.gov.br/receitafederal/pt-br/assuntos/aduana-e-comercio-exterior/classificacao-fiscal-de-mercadorias) | NCM e consulta oficial de classificação | Formato NCM; existência e vigência devem ser revisadas na tabela oficial. |

A [SVRS, em seu índice oficial](https://dfe-portal.svrs.rs.gov.br/Nfe/Documentos), registra MOC 7.00; NT 2025.002 **v1.52**, publicada em 01/10/2026; IT 2025.002 **v1.70** e tabela CST/cClassTrib de 01/10/2026; IT 2023.002 **v2.00** para CFOP, de 25/08/2026. O [aviso oficial de 05/10/2026](https://dfe-portal.svrs.rs.gov.br/Nfce/Avisos) informa implantação da NT 2025.002 v1.52 em homologação em 26/10/2026 e produção em 16/11/2026. Identificar publicação não equivale a implementar todas as suas regras: não se congelam as versões antigas como tabela válida. Contribuinte exclusivo IBS/CBS e particularidades novas da NT 2026.007 exigem evolução do enquadramento antes de emissão.

Próxima evolução normativa: obter os documentos integrais atuais, registrar hashes/versões e intervalos de vigência, importar catálogos oficiais NCM/CEST/CFOP/municípios/IBS-CBS-IS, validar combinações condicionais com o contador. Nenhum endpoint deste módulo consulta serviço governamental/pago ou marketplace.

## Ativação e testes

Não executar build Nest simultaneamente com start:dev, nem iniciar segunda API em 3000.

Em desenvolvimento, após validar a conexão do `.env` e encerrar a API se necessário:

```bash
cd api
npm run migration:run
npm run start:dev
```

Não executar a migration em produção sem plano/autorização. Migração preserva colunas anteriores; rollback elimina **os novos cadastros fiscais**, portanto não deve ser usado para apagar dados de operação.

Testes isolados:

```bash
cd api
npm test -- --runInBand
FISCAL_TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55444/postgres npm run test:fiscal:integration
```

A integração exige PostgreSQL descartável local com privilégio CREATE DATABASE/extensão. Cria banco aleatório, executa migrations, valida rollback/backfill, concorrência de padrão/número, revisão/versionamento, kits, regras genéricas conflitantes, prontidão, auditoria imutável, FK e autorização. Cenários HTTP usam substituto **somente da autenticação JWT**, mantendo CompanyGuard, permissões efetivas e pipe de DTO reais. Não faz chamadas externas, não usa a base operacional e remove apenas o banco aleatório criado pelo teste.

Verificações da entrega: 29 suítes/142 testes unitários; integração fiscal 56 cenários; TypeScript API emitido em `/tmp/omnistock-fiscal-build`, sem apagar dist em uso; frontend `npm run build`; lint escopado aos arquivos novos/alterados (consulte resultado final da execução).

## Limites e próximas etapas

Não implementados: emissão/transmissão, assinatura, certificados, XML final, DANFE, SEFAZ, cancelamento, CC-e, inutilização, motor fiscal definitivo, envio a marketplace, reserva real de numeração. Não há alíquotas fictícias, seleção automática de NCM, nem cálculo de IBS/CBS. Falta certificação integral das versões normativas mais recentes e importação de catálogos dinâmicos. IE por estado, destinatário/CFOP por operação, tabela municipal completa e tratamento fiscal de kits exigem evolução e validação contábil antes de qualquer emissão. A etapa prepara cadastros e contratos, não certifica conformidade fiscal.

### Resultado no desenvolvimento local

Migration aplicada ao PostgreSQL **de desenvolvimento** após os testes descartáveis. Consulta real de visão geral validada sem expor dados empresariais. Nenhuma configuração foi preenchida com códigos deduzidos, nenhum estabelecimento real foi criado para teste e não houve emissão, commit ou push. Regressão de kits/estoque também passou com os artefatos compilados isoladamente e banco descartável.

### CFOP por operação

O cadastro básico e o perfil fiscal do produto não recebem mais `defaultCfop`.
As colunas legadas e os dados históricos permanecem no banco, mas não determinam
CFOP de novas importações de pedidos. Reimportações preservam snapshots já existentes.
O CFOP continua disponível nas regras tributárias da operação. Sua ausência no
perfil do produto não gera pendência de preparação fiscal.

O futuro fluxo de NF-e deverá permitir um CFOP padrão da nota, aplicado aos itens,
com revisão individual e persistência do código por item. Esse fluxo e a emissão
não estão implementados nesta alteração. Não há migration ou remoção de dados.

## FISCAL 3 e 4 — capacidades por canal e configuração fiscal por conexão

### Capacidades (`api/src/fiscal/providers/`)

`FiscalProvider.getCapabilities({ logisticType })` informa, para cada operação (`QUERY_INVOICE`, `DOWNLOAD_XML`, `DOWNLOAD_DANFE`, `PREPARE_FISCAL_DATA`, `REQUEST_ISSUANCE`, `IMPORT_XML`, `CANCEL_INVOICE`, `CORRECTION_LETTER`), como o canal a executa (`API`, `AUTOMATIC`, `MANUAL`, `UNSUPPORTED`), se o Omni já a implementa, a orientação ao vendedor e a página oficial usada. Só uma capacidade `API` com `implemented: true` pode virar botão funcional. Canais sem integração fiscal usam um provedor em que tudo é `UNSUPPORTED`.

Mercado Livre (documentação consultada em 18/12/2026): emissão automática no Full; API de emissão para as outras logísticas (não implementada, exige aprovação); importação de XML só para `drop_off`, `xd_drop_off`, `xd_same_day` e `cross_docking`; cancelamento e carta de correção no painel; download do DANFE não documentado.

### Tipo de envio do pedido

`order_shipments.logistic_type` vem de `GET /shipments/{id}` (com `x-format-new: true`, em `logistic.type`): o pedido do Mercado Livre não traz esse dado. A importação lê o envio uma vez, depois da baixa de estoque; se a leitura falhar, o pedido entra normalmente e o tipo fica vazio até a próxima importação ou notificação de envio. A reimportação preserva o envio já gravado. Envio em contingência (`ready_to_fix`) não é gravado, porque a logística ainda pode mudar.

Contagem por tipo de envio e preenchimento dos pedidos existentes (só leitura no Mercado Livre, sem reimportar o pedido nem mexer no estoque):

```bash
./deploy/compose.sh exec api node dist/database/backfill-shipment-types.js           # só conta
./deploy/compose.sh exec api node dist/database/backfill-shipment-types.js --apply   # preenche, 1 por segundo
```

### Configuração por conexão

Tabela `fiscal_channel_settings` (migration `1800000001200-CreateFiscalChannelSettings.ts`, somente aditiva): uma linha por conexão de marketplace, com provedor, situação do faturador declarada pelo vendedor (`UNKNOWN`, `ENABLED`, `NOT_ENABLED`), observação, quem declarou e quando, e `version`. Não existe endpoint documentado para o Omni verificar sozinho a habilitação do faturador, por isso a situação é declarada. Nenhum certificado ou senha é armazenado.

Endpoints (JWT, `X-Company-Id`, permissões novas `fiscal.channels.read` e `fiscal.channels.manage`):

- `GET /api/fiscal/channels?logisticType=` — conexões da empresa com situação e capacidades.
- `GET /api/fiscal/channels/:connectionId`
- `PUT /api/fiscal/channels/:connectionId` — `{ invoicingStatus, notes?, expectedVersion?, reason }`. `expectedVersion` é obrigatória depois da primeira configuração; versão divergente retorna 409. Toda alteração vai para `fiscal_audit_logs`.
- `GET /api/fiscal/marketplace-products?connectionId=&onlyIncomplete=&page=&limit=` (`fiscal.products.read`) — produtos ativos vinculados a anúncios do Mercado Livre, uma linha por produto mesmo com vários anúncios, com erros e avisos sobre NCM, origem, CSOSN (Simples/MEI), regra tributária no ML (Regime Normal), EAN e peso. Kits são avaliados pelo próprio perfil fiscal e sempre recebem aviso de classificação própria. Nada é escolhido automaticamente.

Testes: `npm run test:fiscal:channels` (PostgreSQL local descartável).

### Plano para aplicar a migration em produção

Não executado. Só com autorização explícita.

1. Confirmar que o backup diário mais recente terminou (`systemctl status omni-backup`) e rodar um backup manual logo antes: `systemctl start omni-backup`.
2. Publicar a versão nova da API. Enquanto a migration não roda, somente as rotas novas `/fiscal/channels` e `/fiscal/marketplace-products` falham; o restante não usa a tabela nova.
3. Rodar `./deploy/compose.sh --profile tools run --rm migrate`. A migration só cria `fiscal_channel_settings` e um índice, sem tocar dados existentes, e leva segundos.
4. Conferir `GET /api/fiscal/channels` com um usuário administrador.

Rollback: a tabela nova só contém declarações feitas depois da migration. Para voltar, reverter a versão da API e, se necessário, rodar somente o `down` desta migration (`DROP TABLE fiscal_channel_settings`), após exportar a tabela se ela já tiver linhas. Não reverter outras migrations. O backup do passo 1 cobre qualquer falha inesperada.

## FISCAL 5 — consulta de notas no Mercado Livre (somente leitura)

O Omni consulta a nota de venda de cada pedido com `GET /users/{seller_id}/invoices/orders/{order_id}` ([Gestão e Consulta de Notas Fiscais](https://developers.mercadolivre.com.br/pt_br/obtendo-nota-fiscal)). Nenhuma chamada de escrita existe: não há emissão, cancelamento, carta de correção, envio de dados fiscais nem importação de XML.

### Dados

Migrations aditivas:

- `1800000001300-AddWaitingMarketplaceFiscalStatus`: novo status `WAITING_MARKETPLACE` (pedido sem nota; o marketplace ou o vendedor no painel precisa agir). O `down` não remove o rótulo do enum, porque o PostgreSQL não permite; ele devolve as linhas para `PENDING`.
- `1800000001400-CreateFiscalDocuments`: `fiscal_documents` (uma linha por nota, única por empresa + provedor + id externo; chave de acesso única por empresa e validada com 44 dígitos), `fiscal_document_orders` (N:N, porque uma nota pode cobrir vários pedidos do carrinho), `fiscal_document_events` (histórico de consultas e mudanças) e as colunas `last_checked_at`, `last_error_code` e `last_error_message` em `order_fiscal_data`.

`order_fiscal_data` e `orders.fiscal_status` passam a ser a projeção da nota de venda vinculada. Notas de outros tipos (devolução, crédito, remessas do Full) são guardadas, mas não alteram o pedido. O payload bruto não é armazenado; erros do marketplace são gravados sem números de CPF/CNPJ nem tokens.

### Regras

- `AUTHORIZED` só com status `authorized` **e** chave de acesso de 44 dígitos. Status desconhecido fica `PROCESSING`, com o valor original em `external_status`.
- O status nunca regride: `AUTHORIZED` só pode virar `CANCELED`, e `CANCELED` é final. Respostas atrasadas ficam registradas como `REGRESSION_IGNORED`.
- Sem nota (HTTP 404): pedido vai para `WAITING_MARKETPLACE`, se ainda não tinha nota.
- Erros (token expirado, limite de requisições, indisponibilidade) não mudam o status; ficam em `last_error_*` e no histórico.
- A consulta é feita fora da transação; a gravação usa lock por pedido, `INSERT ... ON CONFLICT` e `SELECT ... FOR UPDATE`, então webhook, reconciliação, outbox e consulta manual simultâneos geram um só documento e um só vínculo.
- A reimportação do pedido não toca nesses dados (FISCAL 2).

### Gatilhos

- Manual: `POST /api/fiscal/orders/:orderId/sync` (`fiscal.documents.sync`; ADMIN, MANAGER e BILLING por padrão). Limite de uma consulta a cada 10 s por pedido.
- Fila `fiscal-sync` (BullMQ), job `SYNC_ORDER` com `jobId` por pedido, 5 tentativas com backoff exponencial para erros temporários. Se as 5 falharem, a próxima varredura substitui o job com falha e volta a consultar o pedido.
- Agendamento `FISCAL_SYNC_CRON` (padrão a cada 15 min; desligável com `FISCAL_SYNC_ENABLED=false`): consome `order_billing_outbox` e reconsulta pedidos pagos dos últimos 30 dias ainda sem nota final, **somente** em conexões com o faturador declarado `ENABLED` (FISCAL 4) e não consultados nos últimos 20 min.
- Busca única dos pedidos antigos: `node dist/database/backfill-old-invoices.js [--connection-id UUID] [--apply]`, dentro do contêiner da API. Cobre os pedidos pagos há mais de 30 dias, não cancelados, em contas conectadas com a busca ativa, que nunca foram consultados ou cuja última consulta falhou, e as notas autorizadas deles ainda sem XML. Sem `--apply` só mostra a contagem. Com `--apply` põe um job por segundo na mesma fila `fiscal-sync`, com origem `BACKFILL`; quem consulta é a API que já está no ar. Pode ser repetida: retoma o que faltou. Só faz leitura no marketplace.
- Notificações `invoices`: não tratadas nesta etapa. A documentação oficial não descreve o formato do `resource`; a reconciliação cobre o caso.

### Leitura

- `GET /api/fiscal/orders/:orderId` (`fiscal.documents.read`): projeção, documentos, últimos 20 eventos, conta, situação do faturador e capacidades.
- `GET /api/fiscal/documents?status=&connectionId=&from=&to=&invoiceNumber=&orderNumber=&page=&limit=`: lista de notas com os pedidos vinculados.

Testes: `npm run test:fiscal:documents` (51 verificações, PostgreSQL local descartável e cliente HTTP do Mercado Livre simulado).

### Plano para produção

Não executado. Mesmo procedimento da FISCAL 4: backup manual (`systemctl start omni-backup`), publicar a API, rodar `./deploy/compose.sh --profile tools run --rm migrate` (as três migrations fiscais novas são aditivas e rápidas) e conferir `GET /api/fiscal/channels`. Para ativar consultas automáticas, declare o faturador como `ENABLED` na conta. Rollback: voltar a imagem da API; se necessário, rodar só os `down` de `1800000001400` e `1800000001300`, depois de exportar `fiscal_documents` e `fiscal_document_events` caso já tenham linhas.

## FISCAL 6 — XML autorizado (armazenamento e download)

O Omni baixa o XML da NF-e autorizada com `GET /users/{seller_id}/invoices/documents/xml/{invoice_id}/authorized` ([Gestão e Consulta de Notas Fiscais](https://developers.mercadolivre.com.br/pt_br/obtendo-nota-fiscal)), só leitura. O DANFE continua no painel do Mercado Livre, porque a API não documenta o download dele.

### Validação

Antes de gravar, o XML precisa: ter até 2 MB (o limite também vale durante o download), ser UTF-8 válido, não ter `<!DOCTYPE>` nem `<!ENTITY>` (o arquivo nunca passa por um parser XML, o que evita XXE), ter `nfeProc`, `NFe` e `protNFe`, e ter o `Id="NFe…"` do `infNFe` e todos os `chNFe` iguais à chave de acesso da nota no Omni. Um XML de outra nota nunca é gravado. O status `cStat` não é usado para decidir a autorização: ela vem da consulta da FISCAL 5.

### Armazenamento

- Raiz: `FISCAL_STORAGE_DIR` ou, se vazio, `UPLOAD_DIR`. Em produção fica no volume `uploads`, que não é servido pelo Caddy nem pela API e já entra no backup restic.
- Chave gerada pelo servidor: `fiscal/{companyId}/{documentId}.xml.enc`. Nenhum caminho vem do cliente, e há conferência de que o caminho resolvido fica dentro da raiz.
- Criptografia AES-256-GCM com chave derivada por HKDF de `MARKETPLACE_TOKEN_ENCRYPTION_KEY`. A chave do arquivo entra como dado autenticado, então copiar o arquivo de uma nota para o lugar de outra falha na verificação. Sem a chave configurada, nada é gravado.
- Escrita atômica (arquivo temporário + `rename`), arquivo `0600` e pasta `0700`. O SHA-256 do XML em texto claro fica em `xml_sha256` e é conferido a cada leitura.
- O armazenamento é um cache da cópia do marketplace: arquivo ausente ou alterado gera `XML_INTEGRITY_FAILED` e, se a nota está autorizada, o XML é baixado de novo.

### Gatilhos

- Quando a consulta (FISCAL 5) encontra uma nota autorizada sem XML, a fila `fiscal-sync` recebe o job `FETCH_XML` (`jobId` por documento, 5 tentativas com backoff exponencial a partir de 1 min).
- O agendamento periódico também procura notas autorizadas dos últimos 30 dias sem XML, em contas conectadas, com menos de 5 falhas e nenhuma falha na última hora.
- O download pelo usuário busca o XML na hora, se ainda não estiver armazenado.
- Falhas (XML indisponível, inválido, erro do marketplace ou do armazenamento) viram eventos `XML_*` e **nunca** mudam o status fiscal da nota ou do pedido.

### Download

`GET /api/fiscal/documents/:documentId/xml`, com a nova permissão `fiscal.documents.download_xml` (ADMIN, MANAGER e BILLING por padrão; VIEWER e STOCKIST não, porque o XML traz dados do comprador; pode ser liberada por usuário em `fiscal_permission_overrides`).

- Documento de outra empresa: 404. Nota não autorizada: 409. Nota cancelada: o XML autorizado armazenado continua disponível.
- Resposta `application/xml`, `Content-Disposition: attachment; filename="NFe{chave}.xml"`, `Cache-Control: no-store` e `X-Content-Type-Options: nosniff`.
- Cada download vira evento `XML_DOWNLOADED` com o usuário. Logs e eventos guardam só ids, hash e tamanho, nunca o conteúdo do XML.
- `GET /api/fiscal/orders/:orderId` mostra `xmlStored` em cada documento e os eventos de XML.

Testes: `npm run test:fiscal:xml` (32 verificações, PostgreSQL local descartável, cliente do Mercado Livre simulado e pasta temporária), mais os testes unitários `nfe-xml.spec.ts` e `fiscal-storage.service.spec.ts`.

### Plano para produção

Não executado. Esta etapa não tem migration nova: só acrescenta o índice `idx_fiscal_document_events_document` à `1800000001400`, que ainda não rodou em produção. Antes de publicar:

1. Conferir que o volume `uploads` é gravável pelo usuário `node` (UID 1000) e que `MARKETPLACE_TOKEN_ENCRYPTION_KEY` está definido. Perder essa chave torna os XML ilegíveis; eles podem ser baixados de novo do marketplace enquanto ele os mantiver.
2. Seguir o plano da FISCAL 5 (backup manual, publicar a API, rodar as migrations).
3. Rollback: voltar a imagem da API. Os arquivos em `uploads/fiscal/` podem ficar; não são servidos por nenhuma rota antiga.

## FISCAL 7 — telas fiscais

Somente frontend; nenhuma rota nova na API.

- **Pedido** (`/orders/:id`): a seção Fiscal mostra a situação com uma explicação simples, a conta e se o faturador está habilitado (com link para configurar), número/série, data de autorização, protocolo, chave de acesso agrupada, situação do XML, último erro de consulta e o histórico fiscal (consultas, mudanças de situação e eventos do XML). Botões: "Consultar nota no marketplace" (`fiscal.documents.sync`) e "Baixar XML" (`fiscal.documents.download_xml`), cada um só aparece com a permissão e quando o canal implementa a operação.
- **Ações no marketplace**: emitir, DANFE, importar XML, cancelar e carta de correção aparecem só como orientação, com o modo (automático, no painel, indisponível) e o link da documentação. Não existe botão de emissão.
- **Fiscal > Notas fiscais** (`/fiscal/documents`): lista com filtros por situação, conta, período (dias no fuso do usuário, fim inclusivo), número da nota e pedido; links para os pedidos e download do XML.
- **Fiscal > Marketplaces** (`/fiscal/channels`): situação do faturador declarada por conta (alteração com justificativa e controle de versão), capacidades por tipo de logística e relatório de dados fiscais dos produtos anunciados no Mercado Livre.
- O XML é baixado pela API autenticada e salvo pelo navegador; nunca há URL pública do arquivo.

## Conferência antes de emitir (somente leitura)

Mostra se um pedido poderia ter a nota pedida e o que falta. Conferir nunca emite; a emissão é outra rota, desligada por padrão (seção seguinte).

| Conferência | Origem |
|---|---|
| Pagamento aprovado e pedido não cancelado | Omni |
| Conta conectada e faturador não desativado | Omni |
| Tipo de envio conhecido e fora do Full | Omni |
| Mercado Livre já liberou o envio para nota | `GET /shipments/{id}`: só `invoice_pending` conta como liberado; `buffered` aguarda até `lead_time.buffering.date` |
| Ainda não há nota | `GET /users/{id}/invoices/orders/{order}` (mesma consulta do botão, registrada no histórico) |
| Todos os pedidos do mesmo envio estão no Omni, pagos e sem nota | `GET /shipments/{id}/items` |
| Anúncios com dados fiscais completos | `GET /can_invoice/items/{item}` ou `/variations/{variation}` |

- Um impedimento já conhecido no Omni encerra a conferência sem chamar o Mercado Livre.
- Falha ou resposta incompleta do Mercado Livre aparece como "não foi possível conferir" e o pedido nunca fica como pronto.
- "Pronto" vale para o momento da conferência e não garante a autorização da SEFAZ. O resultado não é gravado.
- `can_invoice` funcionou com a conta real em 2026-12-26, com a permissão atual do aplicativo. Ele fala só do anúncio; quem diz se a venda foi liberada é o envio.
- Telas: seção Fiscal do pedido e **Fiscal > Pedidos sem nota** (`/fiscal/issuance`). Conferir exige `fiscal.documents.sync`; ver a lista, `fiscal.documents.read`.
- Sem migration.

## Emissão pelo Omni (desligada por padrão)

Pede ao Mercado Livre a nota de uma venda fora do Full, com `POST /users/{id}/invoices/orders` e `{"orders": [...]}`. Quem calcula impostos, numera, assina e envia à SEFAZ é o Faturador do Mercado Livre; o Omni não guarda certificado nem escolhe CFOP ou alíquota. O Mercado Livre não oferece ambiente de testes: toda nota pedida é real.

### Chaves

Uma nota só pode ser pedida com as duas ligadas e por quem tem `fiscal.documents.issue`:

1. **Geral**: variável `FISCAL_ISSUANCE_ENABLED=true` na API. Ausente ou `false`, nada é enviado e nenhuma conta pode ser ligada.
2. **Por conta**: `fiscal_channel_settings.issuance_enabled`, em **Fiscal > Faturador dos marketplaces**, com justificativa e registro na auditoria (`fiscal.channels.manage`). Desligar funciona sempre.

O aplicativo do Mercado Livre também precisa da permissão de escrita em Faturamento, com a conta reconectada depois. Sem ela o Mercado Livre responde 403 e nenhuma nota é criada.

### Pedido de emissão

1. A pessoa confere o pedido e confirma uma janela com os pedidos, os itens e o valor.
2. A API repete a conferência inteira, com consulta nova da nota de cada pedido do envio. Só segue se estiver "Pronto" e se pedidos e valor forem os que a pessoa confirmou.
3. O pedido de emissão é gravado em `fiscal_issuance_attempts` antes do envio, com quem pediu e quando. O índice único `uq_fiscal_issuance_active_order` permite um só pedido aberto por venda, mesmo com cliques simultâneos ou carrinho.
4. A chamada é feita **uma única vez**, sem repetição automática. Nenhuma fila ou agendamento emite.

| Resposta do Mercado Livre | Situação | Venda liberada para novo pedido? |
|---|---|---|
| Nota autorizada | `AUTHORIZED` | Não |
| Nota em processamento | `PROCESSING`; o Omni consulta até ter resposta | Não |
| Nota rejeitada pela SEFAZ | `REJECTED`, com o motivo | Não: a documentação não descreve reemissão, então a correção é no painel |
| Recusa sem criar nota (400, 401, 403, 404, 422, 429 ou `error_code`) | `REFUSED`, com o motivo de `GET /users/invoices/errors/MLB/{code}` | Sim, após nova conferência |
| Sem resposta, 409, 5xx ou resposta ilegível | `UNCERTAIN`; o Omni consulta e nunca reenvia | Não |

Um pedido gravado há mais de 3 minutos sem resposta (API reiniciada no meio) é mostrado como `UNCERTAIN`.

### Limites

- Não há como liberar um `UNCERTAIN` pela tela. Se a nota não existir no painel do Mercado Livre, emita por lá; a consulta periódica encontra a nota e encerra o pedido.
- Entre a última consulta e o envio, alguém ainda pode emitir a mesma nota no painel. O intervalo é de poucos segundos e, nesse caso, a proteção é a do próprio Mercado Livre.
- O formato e o código HTTP das recusas não estão completos na documentação. Tudo que não é claramente recusa vira `UNCERTAIN`.
- Cancelamento e carta de correção continuam no painel do Mercado Livre.

### Migration e testes

`1800000001600-CreateFiscalIssuance` é aditiva: a coluna `issuance_enabled` (padrão `false`) e as tabelas `fiscal_issuance_attempts` e `fiscal_issuance_attempt_orders`. Para reverter depois de haver emissões, exporte antes as duas tabelas.

`npm run test:fiscal:issue` usa o cliente HTTP real contra um Mercado Livre simulado em um servidor local e conta os envios. `fiscal-safety.spec.ts` garante que existe uma só chamada de escrita de nota, feita só pelo serviço de emissão, e que tudo nasce desligado.
