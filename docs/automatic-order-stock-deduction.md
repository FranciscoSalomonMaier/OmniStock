# Baixa automática de estoque em pedidos

Pedidos pagos com todos os itens vinculados agora baixam o saldo físico dos produtos simples ou componentes de kits durante o processamento. O processamento usa a mesma transação para validar disponibilidade, registrar movimentos `SALE_COMPLETED`, atualizar saldos e gravar eventos de disponibilidade. Não há confirmação manual de baixa. Pedidos sem vínculo ou sem estoque continuam pendentes. Cancelamentos estornam a baixa uma única vez.

## Implantação e reservas antigas

1. Faça backup e confira se não existem movimentos `SALE_COMPLETED` duplicados para o mesmo `(company_id, product_id, reference_id)` de pedido. A migration `1800000000900-UniqueOrderSaleMovement` impõe essa unicidade; se houver duplicatas antigas, investigue-as antes de aplicá-la.
2. Aplique a migration e publique a API e o frontend juntos. A lógica nova reconhece reservas antigas e as conclui ao reprocessar um pedido elegível, sem fazer nova baixa direta para a mesma referência.
3. No servidor, a partir da raiz do projeto, execute `./deploy/compose.sh exec -T api node dist/database/complete-legacy-order-stock.js --company-id <UUID>` depois de publicar a nova imagem. Essa execução é **somente leitura** e lista os pedidos elegíveis e os que exigem revisão. A imagem de produção contém `dist`, mas não `src` nem `ts-node`; o comando `npm run stock:complete-legacy-orders -- --company-id <UUID>` é apenas para o ambiente local com dependências de desenvolvimento.
4. Revise os pedidos listados: pagamento, cancelamentos, snapshots de componentes, reservas, movimentos e saldos físicos. A rotina ignora estados incompatíveis ou snapshots incompletos; não force a baixa desses casos.
5. Somente após a revisão, execute `./deploy/compose.sh exec -T api node dist/database/complete-legacy-order-stock.js --company-id <UUID> --order-id <UUID_DO_PEDIDO> --apply` para converter um pedido por vez. Depois de validar o resultado, a opção `--order-id` pode ser omitida para converter os demais elegíveis da empresa. Cada pedido é concluído em transação separada; repetir a rotina não baixa novamente reservas já concluídas.
6. Compare saldos e movimentos antes e depois. Ao concluir uma reserva de quantidade `q`, o físico e o reservado diminuem em `q`; o disponível permanece igual. Monitore eventos de estoque e sincronizações do marketplace.

A rotina de transição não roda automaticamente em migrations ou no início da aplicação. A conversão dos pedidos elegíveis da Univare foi executada em produção em dezembro de 2026; outras empresas e pedidos excluídos precisam de conciliação individual. Não corrija saldos ou reservas por SQL manual.

Novas vendas pagas baixam o físico sem criar reserva. A interface e a API não permitem mais criar reservas manuais; os registros e as rotas de consulta/encerramento de reservas existentes foram preservados para compatibilidade e auditoria. Na lista de movimentações, os valores de reserva aparecem somente no detalhe quando foram diferentes de zero.

## Disponibilidade baseada no saldo físico

A migration `1800000001000-UsePhysicalStockForAvailability` exige zero reservas ativas e zero saldos reservados em **todas** as empresas. Ela bloqueia novas reservas no banco e atualiza `available_product_stock` para usar somente o saldo físico. A API usa o mesmo critério para produtos simples, componentes de kits, filtros, movimentações e quantidades enviadas ao marketplace. Aplique essa migration apenas depois de executar e conferir a transição acima em cada empresa. Os registros de reservas e movimentos antigos permanecem para auditoria; a rotina de conversão de reservas ativas deve ser executada antes dessa migration. Uma instalação que ainda tenha reservas ativas interromperá a migration sem alterar dados.

A ação "Tentar baixa" usa `POST /api/orders/:id/retry-stock-deduction`. O nome anterior `retry-stock-reservation` permanece somente como alias temporário para clientes com a versão antiga do frontend aberta; não cria reservas.

## Uma única tentativa automática por pedido

Cada pedido pago tem **uma** tentativa automática de baixa. Na primeira vez que é processado pago, o pedido recebe `orders.stock_handled = true`, qualquer que seja o resultado:

- com vínculo e saldo: baixa e segue para `READY_FOR_BILLING`;
- sem saldo: fica `PENDING_STOCK`, com pendência `INSUFFICIENT_STOCK`, e **não** é descontado;
- sem vínculo: fica `PENDING_PRODUCT_LINK` e **não** é descontado.

Depois disso, atualizações automáticas (webhook, reconciliação periódica, importação completa, atualização de entrega) não tentam baixar de novo, e a importação preserva o `processing_status` do pedido. Motivo: o estoque costuma ser lançado ou igualado ao marketplace depois da venda, já sem os itens dela. Uma nova tentativa nesse momento descontaria a mesma venda em dobro (caso do pedido 173, em dezembro de 2026).

Uma nova tentativa só acontece por ação de usuário: "Tentar baixa" ou "Reprocessar" (fila com origem `MANUAL`). A baixa continua idempotente por item, e pedidos não pagos não consomem a tentativa. A migration `1800000001100-AddOrderStockHandled` marca **todos** os pedidos existentes como tratados, de modo que pedidos antigos pendentes nunca descontam sozinhos. Diferenças de estoque desses pedidos devem ser ajustadas manualmente.

Limitação conhecida: uma venda antiga que o Omni ainda não importou chega como pedido novo e tem a sua tentativa. Se houver saldo, ela desconta.

## Validação

O teste `api/test/kits/kits.integration.cjs` usa PostgreSQL descartável e conector falso. Ele cobre venda direta simples e de kit, reprocessamento, concorrência, falta de estoque, cancelamento, outbox e conversão de reserva antiga. Rode também os testes unitários e os builds de API e frontend antes da publicação.
