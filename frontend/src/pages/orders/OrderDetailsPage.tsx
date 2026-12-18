import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useCompany } from "../../hooks/useCompany";
import { orderService } from "../../services/order.service";
import type { OrderDetails } from "../../types/order";
import { fiscalStatusLabel } from "../fiscal/fiscal-documents";
import { OrderFiscalSection } from "./OrderFiscalSection";
import "./orders.css";
export function OrderDetailsPage() {
  const { id = "" } = useParams(),
    { activeCompany, activeMembership } = useCompany(),
    [o, setO] = useState<OrderDetails | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const load = () =>
    orderService
      .get(id)
      .then(setO)
      .catch((e) =>
        setError(e instanceof Error ? e.message : "Pedido não encontrado."),
      );
  useEffect(() => {
    const c = new AbortController();
    orderService
      .get(id, c.signal)
      .then(setO)
      .catch((e) => {
        if (!(e instanceof DOMException && e.name === "AbortError"))
          setError(e instanceof Error ? e.message : "Pedido não encontrado.");
      });
    return () => c.abort();
  }, [id, activeCompany?.id]);
  async function reprocess() {
    if (
      !window.confirm(
        "Deseja enfileirar o reprocessamento deste pedido?\n\n" +
          "Se o pedido ainda não descontou estoque, o reprocessamento tentará descontar agora.",
      )
    )
      return;
    setBusy(true);
    try {
      await orderService.reprocess(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao reprocessar.");
    } finally {
      setBusy(false);
    }
  }
  async function retryStock() {
    if (
      !window.confirm(
        "Deseja descontar o estoque deste pedido agora?\n\n" +
          "Confira antes se o saldo atual já não considera esta venda (por exemplo, se o estoque foi igualado ao marketplace depois dela).",
      )
    )
      return;
    setBusy(true);
    try {
      await orderService.retryStock(id);
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Falha ao tentar baixar o estoque.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function resolve(issueId: string) {
    const note = window.prompt("Descreva o que foi corrigido:");
    if (!note) return;
    await orderService.resolve(id, issueId, note);
    await load();
  }
  async function cancel() {
    const reason = window.prompt("Informe o motivo do cancelamento:");
    if (!reason) return;
    await orderService.cancel(id, reason);
    await load();
  }
  if (!o)
    return (
      <main className="page">
        <Link to="/orders">← Pedidos</Link>
        {error ? <p className="form-error">{error}</p> : <p>Carregando...</p>}
      </main>
    );
  const canResolve = [
      "ADMIN",
      "MANAGER",
      "STOCKIST",
      "BILLING",
      "SUPPORT",
    ].includes(activeMembership?.role ?? ""),
    canReprocess = ["ADMIN", "MANAGER", "SUPPORT"].includes(
      activeMembership?.role ?? "",
    ),
    canCancel = ["ADMIN", "MANAGER", "BILLING"].includes(
      activeMembership?.role ?? "",
    );
  return (
    <main className="page">
      <Link to="/orders">← Pedidos</Link>
      <div className="order-header">
        <div>
          <span className="eyebrow">{o.source}</span>
          <h1>Pedido #{o.internalNumber}</h1>
          <p>ID do pedido no marketplace: {o.externalOrderId ?? "—"}</p>
          {o.marketplacePackId && (
            <p>Número da venda/pacote: {o.marketplacePackId}</p>
          )}
          <p>ID do envio: {o.shipments?.[0]?.externalShipmentId ?? "—"}</p>
        </div>
        <div className="order-actions">
          {canReprocess && o.source === "MARKETPLACE" && (
            <button disabled={busy} onClick={() => void reprocess()}>
              Reprocessar
            </button>
          )}
          {canReprocess &&
            ["PENDING_STOCK", "PENDING_PRODUCT_LINK"].includes(
              o.processingStatus,
            ) && (
              <button disabled={busy} onClick={() => void retryStock()}>
                Tentar baixa
              </button>
            )}
          {canCancel && !["CANCELED", "DELIVERED"].includes(o.orderStatus) && (
            <button className="danger" onClick={() => void cancel()}>
              Cancelar
            </button>
          )}
        </div>
      </div>
      {error && <p className="form-error">{error}</p>}
      <div className="order-layout">
        <section className="order-section">
          <h2>Resumo</h2>
          <p>Pedido: {o.orderStatus}</p>
          <p>Pagamento: {o.paymentStatus}</p>
          <p>Envio: {o.shippingStatus}</p>
          <p>Fiscal: {fiscalStatusLabel[o.fiscalStatus] ?? o.fiscalStatus}</p>
          <p>Processamento: {o.processingStatus}</p>
          {o.stockHandled &&
            o.orderStatus !== "CANCELED" &&
            ["PENDING_STOCK", "PENDING_PRODUCT_LINK"].includes(
              o.processingStatus,
            ) && (
              <p className="muted">
                Estoque não descontado. A baixa automática já foi tentada e não
                será repetida sozinha; use "Tentar baixa" se quiser descontar.
              </p>
            )}
        </section>
        <section className="order-section">
          <h2>Cliente</h2>
          <p>{o.customer?.name ?? "Não informado"}</p>
          <p>{o.customer?.email}</p>
          <p>Documento: {o.customer?.document ?? "—"}</p>
        </section>
        <section className="order-section wide">
          <h2>Itens</h2>
          <table className="order-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Produto</th>
                <th>Quantidade</th>
                <th>Unitário</th>
                <th>Desconto</th>
                <th>Total</th>
                <th>Vínculo</th>
                <th>Disponível</th>
              </tr>
            </thead>
            <tbody>
              {o.items.map((i) => (
                <tr key={i.id}>
                  <td>{i.skuSnapshot}</td>
                  <td>
                    {i.nameSnapshot}
                    {i.components?.length > 0 && (
                      <ul aria-label="Consumo de estoque">
                        {i.components.map((c) => (
                          <li key={c.id}>
                            Consumo de estoque: {c.quantityConsumed} ×{" "}
                            {c.productName}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td>{i.quantity}</td>
                  <td>
                    {i.currency} {i.unitPrice}
                  </td>
                  <td>{i.discountAmount}</td>
                  <td>{i.netAmount}</td>
                  <td>{i.productId ? "Vinculado" : "Pendente"}</td>
                  <td>{i.inventory?.availableQuantity ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="order-section">
          <h2>Pagamento</h2>
          {o.payments.length ? (
            o.payments.map((p, i) => (
              <p key={i}>
                {p.method} · {p.status} · {p.amount}
              </p>
            ))
          ) : (
            <p>Não informado.</p>
          )}
        </section>
        <section className="order-section">
          <h2>Entrega</h2>
          {o.shipments.length ? (
            o.shipments.map((s, i) => (
              <p key={i}>
                {s.status} · rastreio {s.trackingNumber ?? "não informado"}
              </p>
            ))
          ) : (
            <p>Não informada.</p>
          )}
        </section>
        <section className="order-section">
          <h2>Valores</h2>
          <div className="order-values">
            <span>
              Subtotal
              <br />
              <strong>{o.itemsSubtotal}</strong>
            </span>
            <span>
              Frete
              <br />
              <strong>{o.shippingAmount}</strong>
            </span>
            <span>
              Descontos
              <br />
              <strong>{o.discountAmount}</strong>
            </span>
            <span>
              Taxas
              <br />
              <strong>{o.otherFeesAmount}</strong>
            </span>
            <span>
              Comissão
              <br />
              <strong>{o.commissionAmount ?? "Não disponível"}</strong>
            </span>
            <span>
              Total do cliente
              <br />
              <strong>{o.totalAmount}</strong>
            </span>
          </div>
        </section>
        <OrderFiscalSection orderId={o.id} onChanged={() => void load()} />
        <section className="order-section wide">
          <h2>Pendências</h2>
          {!o.issues.length ? (
            <p>Nenhuma pendência.</p>
          ) : (
            o.issues.map((i) => (
              <div className={`order-issue ${i.severity}`} key={i.id}>
                <strong>{i.code}</strong>
                <p>{i.message}</p>
                <span>{i.status}</span>
                {canResolve && i.status === "OPEN" && (
                  <button onClick={() => void resolve(i.id)}>Resolver</button>
                )}
              </div>
            ))
          )}
        </section>
        <section className="order-section wide">
          <h2>Histórico</h2>
          {o.history.map((h) => (
            <p key={h.id}>
              <strong>{new Date(h.occurredAt).toLocaleString("pt-BR")}</strong>{" "}
              · {h.source} · {h.previousOrderStatus ?? "—"} → {h.newOrderStatus}
              <br />
              <small>{h.reason}</small>
            </p>
          ))}
        </section>
      </div>
    </main>
  );
}
