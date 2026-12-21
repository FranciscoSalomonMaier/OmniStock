-- Consultas somente leitura para acompanhar a homologação fiscal (FISCAL 9).
-- Rodar numa sessão read-only: veja docs/fiscal-module.md.
-- 1. Situação fiscal dos pedidos pagos dos últimos 30 dias, por conta
SELECT c.display_name AS conta, o.fiscal_status AS situacao, count(*) AS pedidos
  FROM orders o JOIN sales_channel_connections c ON c.id = o.sales_channel_connection_id AND c.company_id = o.company_id
 WHERE o.payment_status = 'PAID' AND COALESCE(o.purchased_at, o.created_at) > now() - interval '30 days'
 GROUP BY 1, 2 ORDER BY 1, 3 DESC;

-- 2. Eventos fiscais nas últimas 24 h, por tipo
SELECT action AS evento, source AS origem, count(*) AS total
  FROM fiscal_document_events WHERE created_at > now() - interval '24 hours'
 GROUP BY 1, 2 ORDER BY 3 DESC;

-- 3. Últimas falhas (código e mensagem já sanitizados)
SELECT created_at, action, details->>'code' AS codigo, left(details->>'message', 120) AS mensagem, order_id, fiscal_document_id
  FROM fiscal_document_events
 WHERE action IN ('QUERY_FAILED','XML_DOWNLOAD_FAILED','XML_INVALID','XML_STORAGE_FAILED','XML_INTEGRITY_FAILED','REGRESSION_IGNORED')
 ORDER BY created_at DESC LIMIT 50;

-- 4. Notas autorizadas há mais de 1 h ainda sem XML guardado
SELECT d.id, d.invoice_number, d.authorized_at, d.last_checked_at
  FROM fiscal_documents d
 WHERE d.status = 'AUTHORIZED' AND d.xml_storage_key IS NULL
   AND COALESCE(d.authorized_at, d.created_at) < now() - interval '1 hour'
 ORDER BY d.authorized_at DESC LIMIT 50;

-- 5. Divergência: pedido e nota de venda com situações diferentes
SELECT o.internal_number, o.fiscal_status AS pedido, d.status AS nota, d.transaction_type
  FROM orders o
  JOIN order_fiscal_data f ON f.order_id = o.id AND f.company_id = o.company_id
  JOIN fiscal_documents d ON d.id = f.invoice_id AND d.company_id = o.company_id
 WHERE o.fiscal_status <> d.status OR f.fiscal_status <> o.fiscal_status
 LIMIT 50;

-- 6. Pedidos pagos há mais de 2 dias, em contas com faturador habilitado, ainda sem nota
SELECT o.internal_number, o.external_order_id, o.fiscal_status, f.last_checked_at, f.last_error_code
  FROM orders o
  JOIN order_fiscal_data f ON f.order_id = o.id AND f.company_id = o.company_id
  JOIN fiscal_channel_settings s ON s.sales_channel_connection_id = o.sales_channel_connection_id
       AND s.company_id = o.company_id AND s.invoicing_status = 'ENABLED'
 WHERE o.payment_status = 'PAID' AND o.status <> 'CANCELED'
   AND o.fiscal_status IN ('NOT_ISSUED','PENDING','WAITING_MARKETPLACE','PROCESSING','ERROR')
   AND COALESCE(o.purchased_at, o.created_at) < now() - interval '2 days'
 ORDER BY o.purchased_at LIMIT 50;
