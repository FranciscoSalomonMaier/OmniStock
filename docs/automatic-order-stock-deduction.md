# Baixa automática de estoque em pedidos

Pedidos pagos com todos os itens vinculados agora baixam o saldo físico dos produtos simples ou componentes de kits durante o processamento. O processamento usa a mesma transação para validar disponibilidade, registrar movimentos `SALE_COMPLETED`, atualizar saldos e gravar eventos de disponibilidade. Não há confirmação manual de baixa. Pedidos sem vínculo ou sem estoque continuam pendentes. Cancelamentos estornam a baixa uma única vez.

## Implantação e reservas antigas

1. Faça backup e confira se não existem movimentos `SALE_COMPLETED` duplicados para o mesmo `(company_id, product_id, reference_id)` de pedido. A migration `1800000000900-UniqueOrderSaleMovement` impõe essa unicidade; se houver duplicatas antigas, investigue-as antes de aplicá-la.
2. Aplique a migration e publique a API e o frontend juntos. A lógica nova reconhece reservas antigas e as conclui ao reprocessar um pedido elegível, sem fazer nova baixa direta para a mesma referência.
3. No servidor, a partir da raiz do projeto, execute `./deploy/compose.sh exec -T api node dist/database/complete-legacy-order-stock.js --company-id <UUID>` depois de publicar a nova imagem. Essa execução é **somente leitura** e lista os pedidos elegíveis e os que exigem revisão. A imagem de produção contém `dist`, mas não `src` nem `ts-node`; o comando `npm run stock:complete-legacy-orders -- --company-id <UUID>` é apenas para o ambiente local com dependências de desenvolvimento.
4. Revise os pedidos listados: pagamento, cancelamentos, snapshots de componentes, reservas, movimentos e saldos físicos. A rotina ignora estados incompatíveis ou snapshots incompletos; não force a baixa desses casos.
5. Somente após a revisão, execute `./deploy/compose.sh exec -T api node dist/database/complete-legacy-order-stock.js --company-id <UUID> --order-id <UUID_DO_PEDIDO> --apply` para converter um pedido por vez. Depois de validar o resultado, a opção `--order-id` pode ser omitida para converter os demais elegíveis da empresa. Cada pedido é concluído em transação separada; repetir a rotina não baixa novamente reservas já concluídas.
6. Compare saldos e movimentos antes e depois. Ao concluir uma reserva de quantidade `q`, o físico e o reservado diminuem em `q`; o disponível permanece igual. Monitore eventos de estoque e sincronizações do marketplace.

A rotina de transição não roda automaticamente em migrations ou no início da aplicação. Ela **não foi executada em produção**. Pedidos excluídos da rotina precisam de conciliação individual; não corrija saldos ou reservas por SQL manual.

## Validação

O teste `api/test/kits/kits.integration.cjs` usa PostgreSQL descartável e conector falso. Ele cobre venda direta simples e de kit, reprocessamento, concorrência, falta de estoque, cancelamento, outbox e conversão de reserva antiga. Rode também os testes unitários e os builds de API e frontend antes da publicação.
