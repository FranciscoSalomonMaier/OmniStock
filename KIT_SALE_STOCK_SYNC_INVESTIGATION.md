# Investigação: venda de kit sem atualização de estoque

Data da análise inicial: 19/11/2026. Atualização: 22/11/2026. Escopo: código, testes locais com mocks, capturas de tela do usuário e consultas SQL somente de leitura ao PostgreSQL da implantação. Nenhuma chamada direta à API do Mercado Livre, alteração de estoque ou reprocessamento de pedido foi feita. As quantidades do patê são as relatadas pelo usuário, não saldos verificados.

## 1. Resumo executivo

**Causa histórica da venda: ainda não confirmada. A conta correta foi restaurada; o fluxo de venda ainda não foi comprovado.** O usuário forneceu a venda externa `2000016133254255` e o envio `48565743106`. Uma consulta anterior de 22/11/2026 mostrou a conexão `fcf7267c-a303-4b87-b1e6-f142ffbcbd14` associada ao vendedor errado `1183309415`. Após nova autorização, a consulta posterior mostrou a mesma conexão `CONNECTED` como `UNIVARESTORE`/`604560266`. Os cinco anúncios de patê mostrados pelo usuário têm vínculos ativos; cinco envios de estoque recentes concluíram `SUCCESS`. O pedido antigo continua ausente, e ainda não há venda nova importada que prove a reserva automática.

O código implementa a cadeia de expansão de kit, reserva de componentes, recálculo dos kits dependentes e envio automático aos anúncios. A primeira divergência **estrutural** entre a sincronização manual e a venda é anterior ao envio: a manual gera diretamente um evento de estoque; a venda só gera esse evento se um pedido pago, vinculado a produto interno, for processado e sua reserva alterar a disponibilidade. Isso não prova que essa foi a falha do incidente.

**Impacto potencial: ALTO** — disponibilidade antiga em anúncios relacionados pode permitir sobrevenda. Os bloqueios de vínculo e pagamento também podem atingir produtos simples. Uma venda paga reserva: saldo físico 6, reservado 6, disponível 0. A baixa física é operação separada; ver saldo físico 6 imediatamente após o pagamento não comprova erro, mas ver disponível 6 (sem outra explicação) exige investigação.

**Evidências da interface e do banco:** a captura inicial mostrava `REAUTH_REQUIRED` para `UNIVARESTORE`/`604560266` e último sucesso de conexão em 04/11/2026; isso não comprova quando a conta perdeu acesso. Uma reconexão intermediária associou o vendedor errado `1183309415` e três importações `SUCCEEDED` registraram zero pedidos. A captura do Mercado Livre mostra a venda em **18/11/2026 às 11:29**, com uma unidade de feijão e uma do kit de seis patês. Em 22/11, uma nova autorização restaurou `604560266` (`connected_at=2026-11-22 15:27:00.91+00`). O callback OAuth em `mercado-livre-integration.service.ts` substitui `externalAccountId` pelo ID autenticado sem bloquear mudança de vendedor na mesma conexão. Não foram encontrados registros da venda antiga em `orders` nem `marketplace_order_imports` da empresa/conexão; não se consultou diretamente o pedido no Mercado Livre. A seção 12 registra a verificação após essa correção.

## 2. Fluxo real encontrado

### Interpretação do cenário

A captura do Mercado Livre mostra a venda `2000016133254255`, envio `48565743106`, às 11:29 de 18/11/2026, com **1 × Feijão Vermelho Oderich Lata 420g** (SKU exibido `0250`) e **1 × Kit 6 Un Patê De Presunto Oderich 100g** (SKU exibido `0102`) no mesmo pacote. Isso apoia o cenário de **uma unidade do kit**, cujo consumo esperado seria `1 × 6 = 6` patês **se a composição interna ativa realmente contiver seis unidades desse componente**. O feijão demandaria uma unidade adicional se os dois produtos forem itens do mesmo pedido importado e estiver vinculado. A tela do envio não prova a estrutura de `order_items` nem o `pack_id` da API. IDs dos anúncios/variações, vendedor numérico da venda, composição interna, saldos, pagamento e processamento continuam não verificados. Não inferir composição cadastrada apenas do título do anúncio.

### Entrada e processamento

| Caminho | Ponto inicial e percurso | Persistência, retry e observabilidade |
|---|---|---|
| Webhook | `POST /api/webhooks/mercado-livre` → `MercadoLivreWebhookController` → `MercadoLivreWebhookService` → `MarketplaceWebhookService.receive` → `MarketplaceWebhookPublisher` → fila `marketplace-webhook-processing` → `MarketplaceWebhookWorker` → `MercadoLivreWebhookDispatcher.order` → `MarketplaceOrderProcessor.ingest` | `marketplace_webhook_events`; tipos `orders_v2`, `orders` e `created_orders` aceitos pelo adapter. Resposta HTTP 200 depois de registrar o evento, sem esperar consulta do pedido. Deduplicação por identificador/hash; estados `RECEIVED`, `QUEUED`, `PROCESSING`, `PROCESSED`, `IGNORED`, `RETRYING`, `FAILED`, `DEAD_LETTER`. Worker registra `webhook.processed` e falhas; eventos sem conta conectada podem terminar `IGNORED`. |
| Reconciliação periódica | `MarketplaceOrderScheduleService` (`ORDER_SYNC_ENABLED`, padrão verdadeiro; cron padrão a cada 5 minutos) → fila `marketplace-order-reconciliation` → `MarketplaceOrderReconciliationProcessor` → `MarketplaceOrderQueueService` → fila `marketplace-order-import` → `MarketplaceOrderProcessor` | Busca incremental com sobreposição padrão de 10 minutos e paginação. Estado em `marketplace_order_sync_states`; fila com tentativas/backoff. Pode recuperar notificações perdidas **se** conexão, scheduler, janela e worker estiverem saudáveis. Isso não foi verificado em produção. |
| Reconciliação manual | `POST /api/marketplace-accounts/:id/sync-orders` → `MarketplaceOrderAdminController` → mesma fila de reconciliação/importação | Agendamento, não confirmação de reserva. |
| Reprocessamento | `POST /api/orders/:id/reprocess` e ação de tentar reserva novamente → serviços de pedidos/fila | Depende de estado atual; não executar em pedido real nesta investigação. |
| Importação legada do ML | `POST /api/integrations/mercado-livre/connections/:connectionId/sync/orders` → `MercadoLivreController` → `MercadoLivreSyncService` → fila `MERCADO_LIVRE_QUEUE` → `MercadoLivreProcessor.importOrders` | Caminho separado de importação manual. |

Não foi encontrado um consumidor separado de *feed* de notificações além do webhook e da reconciliação. Webhooks de `payments` e `shipments` podem levar à reconsulta do pedido pelo dispatcher; não equivalem por si sós a uma reserva. `MarketplaceOrderProcessor.ingest` consulta o pedido completo via `MercadoLivreConnector.getOrder`; não processa apenas o payload do webhook. O conector confere o vendedor/conta. O mapeamento guarda ID externo, item, variação, SKU, quantidade, status e shipment ID; usa o status do **primeiro pagamento** (`payments[0]`) ou `unknown`. Não foi encontrada modelagem explícita de `pack_id` no pedido normalizado: pedidos de carrinho exigem teste próprio para confirmar se cada pedido/linha será tratado uma só vez. Dados do comprador são persistidos, mas foram deliberadamente excluídos deste relatório e das consultas.

`OrderImportService.ingestMarketplace` grava `marketplace_order_imports` e itens; `importMarketplace` cria/atualiza `orders`, `order_items` e snapshots. Há unicidade por empresa, conexão e pedido externo. Se `externalUpdatedAt` do pedido existente for igual ou posterior ao externo, a importação ordinária retorna o existente; reprocessamento explícito contorna essa condição. A entrada `PAID` depende do `MercadoLivreOrderStatusMapper`; `OrderProcessingService.process` só reserva quando **`paymentStatus === PAID`**, mesmo se o status geral do pedido estiver pago. Isso é uma condição de bloqueio confirmada no código, não uma constatação do status do pedido relatado. Cancelamento chama liquidação `cancel`; baixa definitiva é `OrdersService` → `OrderProcessingService.completeReservations`, após `READY_FOR_BILLING`, não acontece automaticamente no recebimento da venda.

### Vínculo, kit e estoque

`OrderImportService.replaceSnapshots` busca `MarketplaceListing` por `companyId + connectionId + externalItemId + externalVariationId` (inclusive `NULL`), depois um `ProductMarketplaceLink` **ativo** da mesma empresa e então `Product`. O SKU externo é salvo, mas **não é chave alternativa de busca**. A conexão determina o canal; `externalSellerId` consta no anúncio, porém não participa da busca do item. Sem vínculo, o item fica com `product_id = NULL`, abre `PRODUCT_LINK_MISSING` e o pedido vira `PENDING_PRODUCT_LINK`; nenhuma reserva ocorre. Um vínculo de outra empresa/conta não é usado. É preciso verificar no banco qual anúncio e vínculo foram efetivamente selecionados. A indexação de listagens e as restrições de vínculo devem ser conferidas no esquema aplicado; uma busca `findOneBy` não escolhe deterministicamente entre vínculos ativos duplicados caso existam por corrupção de dados.

O kit é `product_bundles` (produto representante) + `product_bundle_components`; não possui saldo físico próprio. `BundlesCompositionService.expandBundleComponents` expande inclusive kits aninhados em componentes físicos e `snapshot` multiplica cada quantidade por `order_items.quantity`, gravando `order_item_components`. Quantidade positiva, unicidade de componente, prevenção de auto-referência/ciclo e coerência de empresa aparecem em entidade, serviço e migração `1800000000100-HardenBundleLifecycle.ts`; a existência das restrições no banco real não foi conferida. A disponibilidade é o mínimo de `floor((current_quantity - reserved_quantity) / quantidade_exigida)` dos componentes físicos; estoque mínimo não entra nessa conta. `InventoryService.reserveOrderItems` não reserva o produto representante do kit; agrupa os componentes, usa locks pessimistas em ordem e rejeita insuficiência. `OrderProcessingService.process` usa uma transação e savepoint: se faltar estoque, reverte a reserva parcial e marca `PENDING_STOCK` com `INSUFFICIENT_STOCK`.

Cada mudança de disponibilidade em `InventoryService.persist` grava no **mesmo EntityManager** saldo, `inventory_movements` e `outbox_events`. `BundlesCompositionService.dependentProducts` acha recursivamente kits ativos que usam o componente; `queueChanges` gera versões/eventos para os kits. No exemplo, se os vínculos existirem e o kit estiver ativo, os produtos afetados serão: o patê simples e os kits de 3 e 6, além de quaisquer outros kits dependentes. Não é possível nomear os anúncios reais sem dados. Uma reserva de 6 deveria deixar `current=6`, `reserved=6`, `available=0`, e os kits com disponibilidade 0; baixa posterior deixa `current=0`, `reserved=0`, `available=0`. Cancelar antes da baixa libera a reserva; cancelar depois gera estorno da venda. `persist` rejeita `current < 0`, `reserved < 0` e `reserved > current`.

`StockOutboxSchedule` agenda `PUBLISH_OUTBOX` na fila `marketplace-stock-sync` a cada segundo se `STOCK_SYNC_ENABLED` (padrão verdadeiro). `MarketplaceStockProcessor.publishOutbox` lê eventos `InventoryAvailabilityChanged`/`InventoryStockSyncRequested`, enfileira `FANOUT` por evento e marca o outbox; `fanout` busca **todos** os vínculos ativos do produto/kit na empresa, com conexão conectada, cria `marketplace_stock_syncs` e jobs `SYNC` por link/versão. O job leva empresa, produto, conta, vínculo, anúncio, variação, versão, quantidade solicitada, origem e correlação; `SYNC` **recalcula** o disponível antes de chamar `updateStock`, inclusive para kits. Usa debounce padrão 2 s, até 5 tentativas e backoff exponencial padrão 5 s; registra `SUCCESS`, `RETRYING`, `FAILED` ou `SUPERSEDED` e divergências. Não foi identificada política explícita de rate limit nesta trilha; o conector pode tratar limites da API, mas isso precisa de teste específico. A publicação BullMQ ocorre após o commit dos eventos de estoque (via outbox), embora publicação e mudança de estado do evento sejam passos separados, cobertos por retry.

Arquivos centrais: `api/src/marketplace-connectors/{webhooks,orders,stock}/*`, `api/src/marketplace-connectors/mercado-livre/mercado-livre.connector.ts`, `api/src/orders/{order-import,order-processing}.service.ts`, `api/src/inventory/inventory.service.ts`, `api/src/product_bundles/bundles-composition/bundles-composition.service.ts`, respectivas entidades e migrações `1723767300000-CreateOrders.ts`, `1723767400000-CreateMarketplaceOrderFlow.ts` e `1800000000100-HardenBundleLifecycle.ts`.

## 3. Linha do tempo do incidente

**Venda externa [relatada] → notificação ou reconciliação [?] → evento/job [?] → pedido importado [?] → anúncio/vínculo [?] → kit e componentes [?] → reserva/movimentação [?] → recálculo/outbox [?] → fanout/SYNC [?] → resposta do ML [?].**

Na primeira verificação visual, a conexão da Univare estava em `REAUTH_REQUIRED` e vinculada a `604560266`: **a reconciliação periódica não selecionava essa conta naquele estado**. Depois, uma reconexão intermediária associou outro vendedor, `1183309415`, e as importações manuais terminaram com zero pedidos. A venda `2000016133254255` é exibida pelo Mercado Livre em 18/11/2026 às 11:29, com envio `48565743106`. Em 22/11, uma segunda autorização restaurou `604560266`; a primeira divergência **confirmada para as importações manuais anteriores** era o vendedor consultado. O pedido antigo continua ausente em `orders` e `marketplace_order_imports` dessa empresa/conexão. Ainda não se verificou o vendedor numérico da venda nem se a conexão estava `REAUTH_REQUIRED` na hora dela.

`[?]` significa **não verificado no incidente**, não falha. A primeira etapa exata que parou só pode ser identificada correlacionando pedido externo, empresa/conta, evento, item, reserva e sync. Se o pedido não existir, começar em entrada/reconciliação; se existir sem produto, em vínculo; se estiver com pagamento diferente de `PAID`, no gate de pagamento; se `PENDING_STOCK`, na reserva; se tiver reserva mas não outbox, na gravação/propagação; se houver sync `FAILED`, no envio externo. Não chamar uma ausência de log de prova isolada.

## 4. Matriz de diagnóstico

Os status abaixo avaliam a **implementação observada**; o estado da ocorrência real continua não verificável sem os dados. Risco é o impacto caso aquela etapa falhe.

| Etapa | Status | Evidência do código / limite | Risco | Arquivos principais |
|---|---|---|---|---|
| Recebimento da notificação | PARCIAL | Rota POST aceita tópicos de pedido; captura anterior mostrou `REAUTH_REQUIRED`; nenhum webhook com o ID desta venda foi encontrado no banco | ALTO | `mercado-livre-webhook.controller.ts`, `mercado-livre-webhook.adapter.ts`, `marketplace-webhook.service.ts` |
| Registro do evento | PARCIAL | `receive` persiste/deduplica; sem conexão `CONNECTED`, pode registrar `IGNORED`. Nenhum evento com este `external_order_id` foi encontrado; isso, isoladamente, não prova ausência de notificação | ALTO | `marketplace-webhook.service.ts`, `marketplace-webhook-event.entity.ts` |
| Criação do job | FUNCIONANDO | Publisher e worker com retry; Redis/worker real não verificados | ALTO | `marketplace-webhook.worker.ts` |
| Importação do pedido | PARCIAL | Três execuções manuais anteriores `SUCCEEDED` com zero itens ocorreram na fase do vendedor errado; conexão agora restaurada para `604560266`. A reconciliação automática marcou sucesso depois, mas ainda não há pedido importado. Pagamento usa primeira entrada, sem `pack_id` explícito | ALTO | `mercado-livre.connector.ts`, `mercado-livre-api.client.ts`, `order-import.service.ts` |
| Vinculação do anúncio | PARCIAL | Escopo empresa/conta/item/variação e link ativo; sem fallback SKU; vínculo real desconhecido | ALTO | `order-import.service.ts` |
| Identificação do kit | FUNCIONANDO | Produto do link é expandido se houver bundle ativo; produto real desconhecido | ALTO | `bundles-composition.service.ts` |
| Expansão dos componentes | FUNCIONANDO | Snapshot multiplica quantidade vendida pelos componentes e protege alterações posteriores | ALTO | `order-processing.service.ts` |
| Reserva | FUNCIONANDO | Transação, locks, estoque suficiente e idempotência por item/componente; execução real desconhecida | CRÍTICO | `inventory.service.ts`, `order-processing.service.ts` |
| Baixa | PARCIAL | Existe como operação separada; recebimento do pedido só reserva | MÉDIO | `orders.service.ts`, `order-processing.service.ts` |
| Movimentação | FUNCIONANDO | `persist` grava movimento e saldo juntos; movimento real não verificado | ALTO | `inventory.service.ts` |
| Recálculo dos kits | FUNCIONANDO | Dependências recursivas e disponibilidade por componentes; dados reais desconhecidos | ALTO | `bundles-composition.service.ts` |
| Descoberta de anúncios | FUNCIONANDO | Fanout por vínculos ativos e conexão conectada; links reais desconhecidos | ALTO | `marketplace-stock.processor.ts` |
| Criação dos jobs de sincronização | FUNCIONANDO | Outbox → FANOUT → SYNC com IDs e retries; jobs reais desconhecidos | ALTO | `marketplace-stock.processor.ts` |
| Atualização no Mercado Livre | NÃO FOI POSSÍVEL VERIFICAR | Código chama `updateStock` e registra resultado; nenhum envio real foi observado | ALTO | `marketplace-stock.processor.ts`, `mercado-livre.connector.ts` |
| Idempotência | PARCIAL | Pedido/evento/reserva/sync têm chaves; cenários de carrinho/concorrência não validados aqui | ALTO | `order-import.service.ts`, `inventory.service.ts`, migrações |
| Transações e concorrência | PARCIAL | Mesma transação e locks em componentes; faltam testes de corrida end-to-end do caso | CRÍTICO | `order-processing.service.ts`, `inventory.service.ts` |

## 5. Sincronização manual × venda

| Etapa | Sincronização manual de estoque | Venda recebida |
|---|---|---|
| Obtém o estoque central | `MarketplaceStockSyncService.requestProduct` lê saldo | `InventoryService.reserveOrderItems` lê/trava saldo após pedido pago e vinculado |
| Considera as reservas | Sim: `current - reserved` | Sim: verifica disponível antes de reservar; `persist` altera reservado |
| Calcula o produto simples | Evento solicitado para produto, envio recalcula disponível | Movimento do componente cria evento de disponibilidade |
| Calcula os kits | `describe`/`SYNC` calculam disponibilidade por componentes | `queueChanges` identifica dependentes; `SYNC` usa o mesmo cálculo |
| Descobre anúncios relacionados | `FANOUT` para o produto solicitado | `FANOUT` para componente e kits dependentes, se eventos foram criados |
| Cria jobs | Cria `InventoryStockSyncRequested` diretamente | Cria `InventoryAvailabilityChanged` somente após alteração de disponibilidade |
| Envia ao Mercado Livre | Worker `SYNC` / conector `updateStock` | Mesmo worker `SYNC` / conector `updateStock` |
| Registra resultado | `marketplace_stock_syncs` e divergências | Mesmas tabelas |

A primeira divergência comprovada **no desenho** é a origem do outbox. Assim, o sucesso manual prova parcialmente cálculo, vínculo ativo, credenciais e saída na ocasião testada, mas não prova que a venda chegou à reserva. Se a reserva existe e o outbox também, a investigação se desloca para `PUBLISH_OUTBOX`, `FANOUT` e `SYNC`.

## 6. Causa raiz, riscos e informações ausentes

- **Causa histórica da venda relatada:** não confirmada. O pedido não existe nas tabelas consultadas dessa empresa/conexão e não há webhook com o ID da venda; isso localiza a investigação antes de vínculo e reserva, mas não determina quando nem por que o evento faltou.
- **Divergência intermediária corrigida:** a mesma conexão `fcf7267c-a303-4b87-b1e6-f142ffbcbd14` passou de `604560266` para `1183309415` em uma autorização intermediária e voltou a `604560266` em 22/11. É a única conexão da empresa. A importação manual usa o ID da conta presente no momento como `seller`; as tentativas com o vendedor errado não recuperariam vendas de `604560266`. O callback OAuth permite substituir o vendedor na mesma conexão. A correção da conta não recuperou automaticamente a venda antiga.
- **Comportamento confirmado que pode contribuir:** `OrderProcessingService.process` exige `paymentStatus=PAID` e item com `productId`; `OrderImportService` usa item+variação e link ativo, sem fallback por SKU. `payments[0]` pode representar mal um pedido com múltiplos pagamentos; precisa de payload sanitizado/teste para provar impacto. Reimportação sem atualização do timestamp externo pode não refazer vínculo novo, exigindo reprocessamento seguro após correção.
- **Hipóteses a testar em ordem:** confirmar o vendedor numérico da venda e corrigir a associação de conta por um fluxo controlado; verificar o histórico da conexão e das notificações em torno da venda; só depois, se o pedido entrar, verificar vínculo de **cada item**, pagamento, estoque e propagação. Se feijão e kit forem dois itens do mesmo pedido, um item sem vínculo ou estoque insuficiente pode impedir a reserva do pedido inteiro. Isso não explica as duas importações manuais com zero itens.
- **Dupla baixa:** proteção por `ORDER_ITEM:<id>` + produto, snapshot e estado da reserva; risco residual **MÉDIO** em caminhos concorrentes/legados não reproduzidos, sobretudo carrinho/reimportação. Não foi constatada dupla baixa. Uma baixa após reserva reduz físico e reservado juntos, sem consumo duplo do disponível.
- **Estoque negativo:** `persist` bloqueia valores negativos e reserva maior que físico; risco pela trilha examinada é **BAIXO**, sujeito a validação concorrente e a outros caminhos de escrita fora deste caso.
- **Falhas silenciosas/observabilidade:** `IGNORED` pode ser esperado para conta não reconhecida e precisa ser consultado; `PENDING_PRODUCT_LINK`, retorno por pagamento não pago e `PENDING_STOCK` não significam necessariamente job falho. `FANOUT` pode completar com zero jobs se não houver vínculos elegíveis. Logs de worker sozinhos não revelam todos esses gates.
- **Informações ausentes:** payload e vendedor numérico da venda conhecida, IDs dos anúncios/variações, composição efetiva, estado das filas/Redis, variáveis `ORDER_SYNC_ENABLED` e `STOCK_SYNC_ENABLED` da implantação, eventos/outbox/syncs e confirmação do estoque externo. A data e hora exibidas na captura não substituem timestamps de API/banco. Não copiar segredos ao coletar essas evidências.

## 7. Localização dos dados afetados (somente leitura)

Executar **apenas pelo responsável autorizado**, com IDs obtidos em canal seguro. Usar sessão SQL `READ ONLY`, limitar resultados, omitir payload JSON, compradores e credenciais da saída compartilhada. As consultas são modelos; ajustar nomes conforme esquema efetivamente implantado. Para `orders`, restringir sempre empresa e conexão. Para procurar webhook `IGNORED`, cuja empresa/conexão pode estar nula, restringir ao vendedor externo e ao pedido conhecidos.

```sql
BEGIN TRANSACTION READ ONLY;

-- Parâmetros agora conhecidos: :external_order_id = '2000016133254255',
-- :shipment_id = '48565743106', :seller_id histórico na captura = '604560266'.
-- Consulta de 22/11: :company_id = '95521ead-2978-4bcd-bfaa-fc2c50fd6336',
-- :connection_id = 'fcf7267c-a303-4b87-b1e6-f142ffbcbd14',
-- external_account_id observado na primeira consulta de 22/11 = '1183309415';
-- após nova autorização, external_account_id atual = '604560266'.
-- Confirmar :company_id e :connection_id no cadastro antes de consultar orders.

-- 1. Pedido e estado, sem comprador, endereço ou payload.
SELECT id, company_id, sales_channel_connection_id, external_order_id,
       status, payment_status, shipping_status, processing_status,
       external_status, external_payment_status, external_updated_at, imported_at
FROM orders
WHERE company_id = :company_id AND sales_channel_connection_id = :connection_id
  AND external_order_id = :external_order_id;

-- 2. Itens, produto escolhido e quantidade realmente vendida.
SELECT id, external_item_id, external_variation_id, external_sku, quantity,
       product_id, product_marketplace_link_id, marketplace_listing_id,
       stock_snapshot_created, stock_sold_quantity
FROM order_items WHERE company_id = :company_id AND order_id = :order_id;

-- 3. Anúncio, variação, vínculos e estado da conexão; não buscar tokens.
SELECT l.id AS listing_id, l.connection_id, l.external_item_id,
       l.external_variation_id, l.external_sku, l.status AS listing_status,
       pl.id AS link_id, pl.product_id, pl.status AS link_status,
       c.status AS connection_status
FROM marketplace_listings l
LEFT JOIN product_marketplace_links pl
  ON pl.marketplace_listing_id = l.id AND pl.company_id = l.company_id
JOIN sales_channel_connections c ON c.id = l.connection_id AND c.company_id = l.company_id
WHERE l.company_id = :company_id AND l.connection_id = :connection_id
  AND l.external_item_id = :external_item_id
  AND l.external_variation_id IS NOT DISTINCT FROM :external_variation_id;

-- 4. Composição ativa, snapshot efetivamente usado e saldos dos componentes.
SELECT b.bundle_product_id, b.active AS bundle_active,
       bc.component_product_id, bc.quantity, bc.active AS component_active
FROM product_bundles b JOIN product_bundle_components bc
  ON bc.bundle_id = b.id AND bc.company_id = b.company_id
WHERE b.company_id = :company_id AND b.bundle_product_id = :product_id;
SELECT oic.order_item_id, oic.component_product_id,
       oic.quantity_per_bundle, oic.quantity_consumed
FROM order_item_components oic
WHERE oic.company_id = :company_id AND oic.order_item_id = :order_item_id;
SELECT product_id, current_quantity, reserved_quantity, version, updated_at
FROM inventory_balances
WHERE company_id = :company_id AND product_id IN (:component_product_id, :product_id);

-- 5. Reserva e movimento; ORDER_ITEM:<id> é a correlação.
SELECT id, product_id, reference_id, quantity, status, created_at, completed_at, canceled_at
FROM inventory_reservations
WHERE company_id = :company_id AND reference_id = CONCAT('ORDER_ITEM:', :order_item_id);
SELECT id, product_id, type, quantity, current_quantity_before, current_quantity_after,
       reserved_quantity_before, reserved_quantity_after, reference_id, occurred_at
FROM inventory_movements
WHERE company_id = :company_id AND reference_id = CONCAT('ORDER_ITEM:', :order_item_id)
ORDER BY occurred_at, id;

-- 6. Notificações, problemas e histórico de status.
SELECT id, event_type, topic, status, attempts, last_error_code,
       received_at, queued_at, processed_at, failed_at, correlation_id
FROM marketplace_webhook_events
WHERE company_id = :company_id AND marketplace_account_id = :connection_id
  AND external_order_id = :external_order_id ORDER BY received_at;
-- Eventos ignorados por falta de conexão podem ter company_id/marketplace_account_id nulos:
SELECT id, external_order_id, status, last_error_code, received_at
FROM marketplace_webhook_events
WHERE marketplace = 'MERCADO_LIVRE' AND external_account_id = :seller_id
  AND external_order_id = :external_order_id ORDER BY received_at;
SELECT code, severity, status, created_at FROM order_issues
WHERE company_id = :company_id AND order_id = :order_id ORDER BY created_at;
SELECT new_order_status, new_payment_status, occurred_at, source
FROM order_status_history WHERE company_id = :company_id AND order_id = :order_id
ORDER BY occurred_at;

-- 7. Eventos de disponibilidade e envios a todos os anúncios afetados.
SELECT id, aggregate_id AS product_id, event_type, status, attempts,
       available_at, processed_at, last_error
FROM outbox_events
WHERE company_id = :company_id AND aggregate_id = :component_product_id
  AND created_at BETWEEN :since AND :until ORDER BY created_at;
SELECT id, product_id, product_marketplace_link_id, marketplace_account_id,
       inventory_event_id, inventory_version, requested_quantity,
       sent_quantity, external_quantity, status, attempt_count,
       last_error_code, requested_at, synchronized_at
FROM marketplace_stock_syncs
WHERE company_id = :company_id AND product_id IN (:component_product_id, :kit3_product_id, :kit6_product_id)
  AND requested_at BETWEEN :since AND :until ORDER BY requested_at;

COMMIT;
```

**Resultado da primeira consulta de 22/11/2026, em transações SQL `READ ONLY`:** a conexão acima pertencia à empresa indicada, estava `CONNECTED`, apontava para o vendedor errado `1183309415` e registrava `connected_at=2026-11-20 02:18:33.775+00`. Era a única conexão de canal cadastrada para essa empresa. `orders` não continha a venda `2000016133254255` nessa empresa/conexão; `marketplace_order_imports` não continha essa venda nem o envio `48565743106`. `marketplace_webhook_events` não continha linha com esse `external_order_id` em nenhum vendedor; a busca específica por `604560266` também retornou zero. Na janela 18–21/11 UTC, não foram encontrados webhooks registrados para `604560266` ou `1183309415`. Isso não comprova ausência de notificações no Mercado Livre ou em logs fora do banco. Não se consultaram `order_items`, reservas, saldos e envios dessa venda, pois o pedido não existe no banco consultado. Nenhum payload, comprador ou token foi lido. A seção 12 descreve a nova consulta após a correção da conta.

**Nota operacional:** uma tentativa de SSH com a chave restrita de implantação acionou automaticamente o script remoto de deploy, apesar de o comando solicitado ser apenas `pwd`. O script informou que o Git já estava atualizado e iniciou o build de imagens; a sessão foi interrompida nessa etapa. Uma verificação posterior mostrou API/frontend em execução há 8 dias e PostgreSQL/Redis há 3 semanas, sem reinício observado. Não houve comando de migration, reprocessamento, atualização de estoque ou conclusão de deploy nesta investigação.

Para outros kits aninhados, usar a mesma CTE recursiva de `BundlesCompositionService.dependentProducts` e consultar seus eventos/vínculos. A presença de `outbox_events` do componente sem `marketplace_stock_syncs` aponta para publisher/fanout ou ausência de link; o status `FAILED` aponta para worker/conector. A ausência de evento após reserva/movimento precisa de verificação transacional/versionamento. Jobs BullMQ **não são tabelas PostgreSQL**; o responsável pode consultar estados e erros pela interface administrativa/Redis de forma somente leitura, correlacionando `webhook-{eventId}-{generation}`, `event-{outboxId}` e `{linkId}-{inventoryVersion}`; não executar `retry`, `run` ou `sync`. Logs do container API podem ser lidos com `./deploy/compose.sh logs --since ... api`, filtrando por `correlationId`, `webhook.received`, `webhook.processed`, `marketplace.order.processed/failed`, `marketplace.stock.synchronized` e códigos de erro, sem publicar linhas com dados sensíveis.

## 8. Correção recomendada (sem implementação)

Confirmar no Mercado Livre o **ID numérico do vendedor da venda** `2000016133254255`; a conexão foi restaurada para `604560266`, mas a captura da venda não mostra o vendedor. O callback OAuth deve ser revisto para impedir que uma reconexão substitua silenciosamente o vendedor de uma conexão existente. Para recuperar a venda antiga, conferir os dois itens e seus vínculos antes de uma importação controlada: os anúncios ativos de feijão com SKU `0250` estão sem vínculo e podem bloquear a reserva do pedido inteiro. Depois, comparar pedidos e saldos e acompanhar reservas e sincronização. Para provar a automação futura, observar uma venda paga nova de produto vinculado do webhook/importação até o evento de estoque e o `SYNC` bem-sucedido.

Uma correção de lógica/observabilidade provavelmente dispensa migration; alterações de constraints, campos de pack/pagamentos ou histórico exigiriam migration nova, análise de compatibilidade e execução separadamente aprovada. Evitar reprocessamento automático amplo: pode afetar pedidos já reservados e anúncios que mudaram de vínculo. Preservar snapshots, idempotência e estoque de outras empresas.

## 9. Plano de testes

**Executado:** cinco suítes unitárias locais, 47 testes aprovados: `bundles-composition.service.spec.ts`, `mercado-livre-webhook.adapter.spec.ts`, `mercado-livre-webhook.dispatcher.spec.ts`, `marketplace-stock-sync.service.spec.ts`, `mercado-livre-order-status.mapper.spec.ts`. Elas verificam unidades isoladas com mocks; não reproduzem o incidente. Consultas SQL de leitura à produção identificaram a divergência de vendedor e ausência do pedido/evento. **Não executado:** integração que escreva em PostgreSQL/Redis, E2E, webhook/pedido real, chamada à API do Mercado Livre ou importação de pedidos na produção. O arquivo `api/test/kits/kits.integration.cjs` foi localizado, mas não executado porque grava no banco.

Teste de integração proposto, em banco descartável autorizado e conector falso: componente patê com físico 6 e reserva 0, anúncio unitário e kits ativos de 3/6. Importar pedido pago com **uma unidade do kit de 6**. Verificar item=1, snapshot de componente=6, uma reserva e um movimento `RESERVATION` de 6, saldo 6/6/0, disponibilidade unitária 0 e kits 0/0, eventos para componente e ambos kits, fanout para todos os links ativos, envios 0. Completar venda: saldo 0/0/0, movimento `SALE_COMPLETED` de 6. Em teste adicional que reproduza a captura, incluir uma unidade de feijão como segundo item do mesmo pedido e verificar reserva independente de uma unidade; repetir com feijão sem vínculo ou sem estoque para verificar que nenhuma reserva parcial permanece. Nenhuma chamada à API real.

Cenários adicionais, cada qual com asserção de quantidade, eventos e ausência de duplicação:

1. Mesma notificação duas vezes: evento deduplicado e só uma reserva.
2. Mesmo pedido reimportado, timestamp igual e mais novo: sem novo consumo; atualização de status preservada.
3. Cancelamento antes da baixa: 6/0/6, uma liberação.
4. Cancelamento depois da baixa: 6/0/6, um estorno.
5. Duas unidades do kit de 3: seis componentes, nunca dois.
6. Duas vendas simultâneas sobre seis unidades: somente uma reserva de seis ou bloqueio consistente.
7. Falha externa: retry/backoff, estoque central correto e `FAILED`/divergência rastreável.
8. Dois anúncios do mesmo produto: ambos recebem o mesmo novo disponível.
9. Dois kits compartilhando componente: ambos recalculados; kits aninhados também.
10. Pedido de carrinho/pack: itens e pedidos corretos, sem duplicar consumo entre subpedidos.
11. Produto simples: reserva uma unidade por unidade vendida.
12. Variação: link da variação correta, sem cair na listagem sem variação.
13. Vínculo inativo: `PENDING_PRODUCT_LINK`, sem reserva e sem envio por esse link.
14. Vínculo de outra empresa/conta: nunca associado ao pedido.

Testar ainda pagamento `unknown`/múltiplos pagamentos, pedido pago com item sem link, `PENDING_STOCK`, reinício do worker entre outbox e job, execução paralela de webhook/reconciliação, venda junto com ajuste manual, múltiplas reservas no mesmo componente, falha de token, recurso externo ausente e `STOCK_SYNC_ENABLED=false`. Confirmar logs com IDs de correlação sem segredos.

## 10. Reconciliação após correção

Não executar ainda. Com autorização e cópia/backup apropriado, inventariar pedidos externos do período e comparar com `orders`, `order_items`, snapshots, reservas, movimentos e saldos por empresa. Classificar cada pedido como ausente, sem vínculo, não pago, sem estoque, reservado, baixado ou cancelado; separar falhas de envio externo. Reconciliar eventos/outbox/syncs e quantidades anunciadas para cada produto simples e kit dependente. Validar manualmente composição e status do pedido antes de qualquer reprocessamento. Aplicar depois ações idempotentes e pontuais, com trilha de auditoria e validação de quantidades antes/depois; não criar reservas compensatórias por SQL manual nem repetir baixa já concluída. Em seguida, recalcular disponibilidade e reenviar somente anúncios divergentes, monitorando confirmação do canal.

## 11. Recomendação final

**CONTA CORRETA RESTAURADA E ENVIO DE ESTOQUE CONFIRMADO; AUTOMATIZAÇÃO APÓS VENDA AINDA NÃO COMPROVADA.** A conexão agora está associada a `UNIVARESTORE`/`604560266`, os cinco vínculos mostrados estão ativos e os cinco envios recentes de estoque terminaram `SUCCESS`. A venda antiga não consta no sistema. Como o feijão mostrado no mesmo pacote não tem vínculo nos anúncios ativos encontrados, uma importação desse pedido pode ficar `PENDING_PRODUCT_LINK`, impedindo a reserva de todos os itens. A composição do kit de seis está ativa e exige seis patês.

Prioridade imediata: vincular corretamente o anúncio de feijão envolvido na venda antiga após identificar seu item/variação, conferir o vendedor e recuperar o pedido por um procedimento controlado. A reconexão não reprocessa automaticamente notificações antigas, e a reconciliação periódica recente ainda não trouxe a venda de 18/11. Antes de cadastrar mais produtos, acompanhar uma venda nova paga de produto vinculado e confirmar pedido, reserva dos componentes, evento de disponibilidade e sincronização dos anúncios relacionados.

## 12. Verificação após restaurar a conta (22/11/2026)

Consultas ao PostgreSQL de produção em transações `READ ONLY`, sem payload, comprador ou credenciais: a conexão `fcf7267c-a303-4b87-b1e6-f142ffbcbd14` está `CONNECTED` como `UNIVARESTORE`/`604560266`, com `connected_at=2026-11-22 15:27:00.91+00`. Os cinco anúncios de patê apresentados na captura pertencem a esse vendedor e têm vínculos `ACTIVE`, com última validação registrada como `VALID`. Isso confirma o estado dos vínculos no banco, não a entrega futura de webhooks.

Em 22/11, cinco `marketplace_stock_syncs` desses anúncios concluíram `SUCCESS`, cada um com `sent_quantity = external_quantity`: patê simples `4` (`source=MANUAL`), kits de 3 `1` e de 6, 12 e 24 `0` (`source=BUNDLE_COMPONENT_CHANGE`). O kit de 6 possui bundle e componente ativos com quantidade `6`. O saldo do patê simples observado era físico `4`, reservado `0`, disponível `4`; portanto, kit de 6 com disponibilidade `0` é coerente. O sucesso desses envios comprova a saída de estoque nesta ocasião, inclusive propagação de alterações de componente para kits; não testa a cadeia de entrada e reserva de uma nova venda.

`marketplace_order_sync_states.last_successful_at=2026-11-22 19:50:00.186+00` sem `last_error` mostra reconciliação recente concluída, mas nenhum pedido novo foi encontrado em `orders` da conexão e a venda antiga permanece ausente em `marketplace_order_imports`. Também não foram encontrados webhooks da conta `604560266` desde a reconexão até a consulta. Os dois anúncios ativos encontrados com SKU externo `0250` (feijão) não têm `ProductMarketplaceLink`. Sem o ID do anúncio da linha vendida, não se sabe qual dos dois corresponde ao pedido antigo; se ele contiver um desses itens, `OrderProcessingService.process` marcará `PENDING_PRODUCT_LINK` para o pedido inteiro e não reservará o kit, mesmo com a conexão correta.
