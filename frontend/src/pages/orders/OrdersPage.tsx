import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useCompany } from "../../hooks/useCompany";
import { orderService } from "../../services/order.service";
import type { OrderListItem } from "../../types/order";
import "./orders.css";
const label: Record<string, string> = {
  NEW: "Novo",
  PAID: "Pago",
  AWAITING_INVOICE: "Aguardando faturamento",
  INVOICED: "Faturado",
  READY_TO_SHIP: "Pronto para expedição",
  SHIPPED: "Enviado",
  DELIVERED: "Entregue",
  CANCELED: "Cancelado",
  ERROR: "Erro",
  PENDING: "Pendente",
  NOT_ISSUED: "Não emitido",
  WAITING_MARKETPLACE: "Aguardando marketplace",
  UNKNOWN: "Desconhecido",
};
export function OrdersPage({ issuesOnly = false }: { issuesOnly?: boolean }) {
  const { activeCompany } = useCompany(),
    [items, setItems] = useState<OrderListItem[]>([]),
    [summary, setSummary] = useState<Record<string, number>>({}),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState(""),
    [payment, setPayment] = useState(""),
    [processing, setProcessing] = useState(""),
    [page, setPage] = useState(1),
    [pages, setPages] = useState(1),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const load = useCallback(
    (signal?: AbortSignal) => {
      const q = new URLSearchParams({ page: String(page), limit: "20" });
      if (search) q.set("search", search);
      if (status) q.set("orderStatus", status);
      if (payment) q.set("paymentStatus", payment);
      if (processing) q.set("processingStatus", processing);
      if (issuesOnly) q.set("withIssues", "true");
      setLoading(true);
      return Promise.all([
        orderService.list(q, signal),
        orderService.summary(signal),
      ])
        .then(([r, s]) => {
          setItems(r.data);
          setPages(r.meta.totalPages);
          setSummary(s);
          setError("");
        })
        .catch((e) => {
          if (!(e instanceof DOMException && e.name === "AbortError"))
            setError(
              e instanceof Error ? e.message : "Falha ao carregar pedidos.",
            );
        })
        .finally(() => setLoading(false));
    },
    [page, payment, processing, search, status, issuesOnly],
  );
  useEffect(() => {
    const c = new AbortController(),
      t = setTimeout(() => void load(c.signal), 300);
    return () => {
      clearTimeout(t);
      c.abort();
    };
  }, [activeCompany?.id, load]);
  return (
    <main className="page">
      <div className="order-header">
        <div>
          <span className="eyebrow">Vendas</span>
          <h1>{issuesOnly ? "Pendências de pedidos" : "Pedidos"}</h1>
          <p>
            Acompanhe pedidos, pagamentos, faturamento e entregas da empresa
            selecionada.
          </p>
        </div>
      </div>
      <div className="order-cards">
        <div className="order-card">
          <span>Novos</span>
          <strong>{summary.new ?? 0}</strong>
        </div>
        <div className="order-card">
          <span>Aguardando faturamento</span>
          <strong>{summary.awaitingInvoice ?? 0}</strong>
        </div>
        <div className="order-card">
          <span>Prontos para expedição</span>
          <strong>{summary.readyToShip ?? 0}</strong>
        </div>
        <div className="order-card">
          <span>Com pendências</span>
          <strong>{summary.withIssues ?? 0}</strong>
        </div>
        <div className="order-card">
          <span>Cancelados</span>
          <strong>{summary.canceled ?? 0}</strong>
        </div>
      </div>
      <div className="order-filters">
        <input
          placeholder="Número interno, pedido, venda, cliente ou SKU"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Todos os status</option>
          {[
            "NEW",
            "PAID",
            "AWAITING_INVOICE",
            "INVOICED",
            "READY_TO_SHIP",
            "SHIPPED",
            "DELIVERED",
            "CANCELED",
            "ERROR",
          ].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select value={payment} onChange={(e) => setPayment(e.target.value)}>
          <option value="">Todos os pagamentos</option>
          {[
            "PENDING",
            "AUTHORIZED",
            "PAID",
            "REFUNDED",
            "CANCELED",
            "REJECTED",
            "UNKNOWN",
          ].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select
          value={processing}
          onChange={(e) => setProcessing(e.target.value)}
        >
          <option value="">Todos os processamentos</option>
          {[
            "RECEIVED",
            "IMPORTING",
            "PENDING_PRODUCT_LINK",
            "PENDING_STOCK",
            "READY_FOR_BILLING",
            "PROCESSING_ERROR",
          ].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <button
          className="secondary"
          onClick={() => {
            setSearch("");
            setStatus("");
            setPayment("");
            setProcessing("");
            setPage(1);
          }}
        >
          Limpar filtros
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
      {loading ? (
        <p>Carregando...</p>
      ) : !items.length ? (
        <p className="empty-state">
          {search || status || payment || processing
            ? "Não foram encontrados pedidos para os filtros selecionados."
            : "Ainda não existem pedidos nesta empresa."}
        </p>
      ) : (
        <div className="table-wrap">
          <table className="order-table">
            <thead>
              <tr>
                <th>Número</th>
                <th>Externo / canal</th>
                <th>Cliente</th>
                <th>Itens</th>
                <th>Total</th>
                <th>Pagamento</th>
                <th>Pedido</th>
                <th>Fiscal</th>
                <th>Envio</th>
                <th>Operacional</th>
                <th>Data</th>
                <th>Pendências</th>
              </tr>
            </thead>
            <tbody>
              {items.map((o) => (
                <tr key={o.id}>
                  <td>
                    <Link to={`/orders/${o.id}`}>
                      #{String(o.internalNumber).padStart(6, "0")}
                    </Link>
                  </td>
                  <td>
                    {o.externalOrderId ?? "Manual"}
                    <br />
                    {o.marketplacePackId && (
                      <small>
                        Venda #{o.marketplacePackId}
                        <br />
                      </small>
                    )}
                    <small>{o.channelName ?? "OmniStock"}</small>
                  </td>
                  <td>{o.customerName}</td>
                  <td>
                    {o.itemsCount} · {o.totalQuantity}
                  </td>
                  <td>
                    {o.currency} {o.totalAmount}
                  </td>
                  <td>
                    <span className={`order-badge ${o.paymentStatus}`}>
                      {label[o.paymentStatus] ?? o.paymentStatus}
                    </span>
                  </td>
                  <td>
                    <span className={`order-badge ${o.orderStatus}`}>
                      {label[o.orderStatus] ?? o.orderStatus}
                    </span>
                  </td>
                  <td>{label[o.fiscalStatus] ?? o.fiscalStatus}</td>
                  <td>{label[o.shippingStatus] ?? o.shippingStatus}</td>
                  <td>
                    <span className={`order-badge ${o.processingStatus}`}>
                      {o.processingStatus}
                    </span>
                  </td>
                  <td>
                    {o.purchasedAt
                      ? new Date(o.purchasedAt).toLocaleString("pt-BR")
                      : "—"}
                  </td>
                  <td>
                    {o.issuesCount ? `${o.issuesCount} aberta(s)` : "Nenhuma"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="pagination">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)}>
          Anterior
        </button>
        <span>
          {page} / {pages || 1}
        </span>
        <button disabled={page >= pages} onClick={() => setPage(page + 1)}>
          Próxima
        </button>
      </div>
    </main>
  );
}
