import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { IssuanceResult } from "./IssuanceResult";
import {
  checkIssuance,
  formatDateTime,
  listWithoutInvoice,
  type IssuanceView,
} from "./fiscal-documents";

const LIMIT = 20;
const money = (value: string) =>
  Number(value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Paid orders outside Full without an invoice, and what each one misses. */
export function FiscalIssuancePanel({
  permissions,
  onError,
}: {
  permissions: string[];
  onError: (e: unknown) => void;
}) {
  const [page, setPage] = useState(1),
    [rows, setRows] = useState<IssuanceView[]>([]),
    [total, setTotal] = useState(0),
    [loadedPage, setLoadedPage] = useState(0),
    [checking, setChecking] = useState<string | null>(null);
  const canCheck = permissions.includes("fiscal.documents.sync");
  const loading = loadedPage !== page;

  useEffect(() => {
    let alive = true;
    listWithoutInvoice(page, LIMIT)
      .then((r) => {
        if (!alive) return;
        setRows(r.data);
        setTotal(r.meta.total);
      })
      .catch((e: unknown) => alive && onError(e))
      .finally(() => alive && setLoadedPage(page));
    return () => {
      alive = false;
    };
  }, [page, onError]);

  /** One order at a time, so the marketplace is not flooded. */
  async function check(ids: string[]) {
    try {
      for (const id of ids) {
        setChecking(id);
        const result = await checkIssuance(id);
        setRows((list) => list.map((r) => (r.order.id === id ? result : r)));
      }
    } catch (e) {
      onError(e);
    } finally {
      setChecking(null);
    }
  }

  return (
    <>
      <p>
        Vendas pagas do Mercado Livre, fora do Full, que ainda não têm nota. O
        Omni mostra o que falta em cada uma. Nenhuma nota é emitida por aqui.
      </p>
      {canCheck && rows.length > 0 && (
        <div className="fiscal-actions">
          <button
            className="primary"
            disabled={loading || checking !== null}
            onClick={() => void check(rows.map((r) => r.order.id))}
          >
            {checking ? "Conferindo…" : "Conferir todos desta página"}
          </button>
        </div>
      )}
      <div className="fiscal-table">
        <table>
          <thead>
            <tr>
              <th>Pedido</th>
              <th>Venda</th>
              <th>Conferência</th>
              {canCheck && <th>Ação</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.order.id}>
                <td>
                  <Link
                    to={`/orders/${r.order.id}`}
                    className="fiscal-order-link"
                  >
                    #{r.order.internalNumber}
                  </Link>
                  <small>{r.order.externalOrderId}</small>
                  <small>{r.order.account}</small>
                </td>
                <td>
                  {money(r.order.totalAmount)}
                  <small>{formatDateTime(r.order.purchasedAt)}</small>
                </td>
                <td>
                  <IssuanceResult view={r} />
                </td>
                {canCheck && (
                  <td>
                    <button
                      disabled={loading || checking !== null}
                      onClick={() => void check([r.order.id])}
                    >
                      {checking === r.order.id ? "Conferindo…" : "Conferir"}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {loading && <p>Carregando pedidos…</p>}
        {!loading && !rows.length && (
          <p className="fiscal-empty">
            Nenhuma venda paga fora do Full está sem nota.
          </p>
        )}
      </div>
      <div className="fiscal-actions">
        <button
          disabled={page === 1 || checking !== null}
          onClick={() => setPage((p) => p - 1)}
        >
          Anterior
        </button>
        <span>
          Página {page} · {total} pedido{total === 1 ? "" : "s"}
        </span>
        <button
          disabled={page * LIMIT >= total || checking !== null}
          onClick={() => setPage((p) => p + 1)}
        >
          Próxima
        </button>
      </div>
    </>
  );
}
