import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../../services/api";
import {
  downloadFiscalXml,
  fiscalStatusLabel,
  formatDateTime,
  HOMOLOGATION_LABEL,
  listFiscalDocuments,
  type FiscalDocumentView,
} from "./fiscal-documents";

interface Filters {
  status: string;
  connectionId: string;
  from: string;
  to: string;
  invoiceNumber: string;
  orderNumber: string;
}
const EMPTY: Filters = {
  status: "",
  connectionId: "",
  from: "",
  to: "",
  invoiceNumber: "",
  orderNumber: "",
};
const LIMIT = 20;

/** Invoices found at the marketplaces, with filters and XML download. */
export function FiscalDocumentsPanel({
  permissions,
  onError,
}: {
  permissions: string[];
  onError: (e: unknown) => void;
}) {
  const [draft, setDraft] = useState<Filters>(EMPTY),
    [filters, setFilters] = useState<Filters>(EMPTY),
    [page, setPage] = useState(1),
    [rows, setRows] = useState<FiscalDocumentView[]>([]),
    [total, setTotal] = useState(0),
    [loadedKey, setLoadedKey] = useState(""),
    [busy, setBusy] = useState<string | null>(null),
    [connections, setConnections] = useState<
      Array<{ connectionId: string; displayName: string }>
    >([]);
  const canXml = permissions.includes("fiscal.documents.download_xml");

  useEffect(() => {
    if (!permissions.includes("fiscal.channels.read")) return;
    apiRequest<{
      data: Array<{ connectionId: string; displayName: string }>;
    }>("/fiscal/channels")
      .then((r) => setConnections(r.data))
      .catch(() => setConnections([]));
  }, [permissions]);

  const requestKey = JSON.stringify({ filters, page });
  const loading = loadedKey !== requestKey;
  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
    for (const [key, value] of Object.entries(filters)) {
      if (!value) continue;
      // Dates are whole days in the user's time zone; "to" is inclusive.
      if (key === "from")
        q.set(key, new Date(`${value}T00:00:00`).toISOString());
      else if (key === "to") {
        const end = new Date(`${value}T00:00:00`);
        end.setDate(end.getDate() + 1);
        q.set(key, end.toISOString());
      } else q.set(key, value.trim());
    }
    listFiscalDocuments(q)
      .then((r) => {
        if (!alive) return;
        setRows(r.data);
        setTotal(r.meta.total);
      })
      .catch((e: unknown) => alive && onError(e))
      .finally(() => alive && setLoadedKey(requestKey));
    return () => {
      alive = false;
    };
  }, [filters, page, requestKey, onError]);

  async function download(doc: FiscalDocumentView) {
    setBusy(doc.id);
    try {
      await downloadFiscalXml(doc);
      setRows((list) =>
        list.map((d) => (d.id === doc.id ? { ...d, xmlStored: true } : d)),
      );
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  }
  const set = (key: keyof Filters, value: string) =>
    setDraft((d) => ({ ...d, [key]: value }));

  return (
    <>
      <p>
        Notas encontradas nos marketplaces. O Omni só consulta e guarda o XML;
        emissão, cancelamento e carta de correção são feitos no painel do
        marketplace.
      </p>
      <form
        className="fiscal-filters"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setFilters(draft);
        }}
      >
        <label>
          Situação
          <select
            value={draft.status}
            onChange={(e) => set("status", e.target.value)}
          >
            <option value="">Todas</option>
            {["AUTHORIZED", "PROCESSING", "REJECTED", "CANCELED"].map((s) => (
              <option key={s} value={s}>
                {fiscalStatusLabel[s]}
              </option>
            ))}
          </select>
        </label>
        {connections.length > 0 && (
          <label>
            Conta
            <select
              value={draft.connectionId}
              onChange={(e) => set("connectionId", e.target.value)}
            >
              <option value="">Todas</option>
              {connections.map((c) => (
                <option key={c.connectionId} value={c.connectionId}>
                  {c.displayName}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          De
          <input
            type="date"
            value={draft.from}
            onChange={(e) => set("from", e.target.value)}
          />
        </label>
        <label>
          Até
          <input
            type="date"
            value={draft.to}
            onChange={(e) => set("to", e.target.value)}
          />
        </label>
        <label>
          Número da nota
          <input
            inputMode="numeric"
            maxLength={30}
            value={draft.invoiceNumber}
            onChange={(e) => set("invoiceNumber", e.target.value)}
          />
        </label>
        <label>
          Pedido
          <input
            placeholder="Nº interno ou do marketplace"
            maxLength={60}
            value={draft.orderNumber}
            onChange={(e) => set("orderNumber", e.target.value)}
          />
        </label>
        <div className="fiscal-actions">
          <button className="primary" type="submit">
            Filtrar
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(EMPTY);
              setFilters(EMPTY);
              setPage(1);
            }}
          >
            Limpar
          </button>
        </div>
      </form>
      <div className="fiscal-table">
        <table>
          <thead>
            <tr>
              <th>Nota</th>
              <th>Situação</th>
              <th>Pedidos</th>
              <th>Data</th>
              <th>XML</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id}>
                <td>
                  <strong>
                    Nº {d.invoiceNumber ?? "—"} · Série {d.invoiceSeries ?? "—"}
                  </strong>
                  <small>
                    {d.transactionType && d.transactionType !== "sale"
                      ? `${d.transactionType} · `
                      : ""}
                    {d.accessKey ?? "Sem chave de acesso"}
                  </small>
                </td>
                <td>
                  <span className={`fiscal-badge status-${d.status}`}>
                    {fiscalStatusLabel[d.status] ?? d.status}
                  </span>
                  {d.environment === "HOMOLOGATION" && (
                    <span className="fiscal-badge homologation">
                      {HOMOLOGATION_LABEL}
                    </span>
                  )}
                  {d.lastErrorMessage && <small>{d.lastErrorMessage}</small>}
                </td>
                <td>
                  {d.orders?.length
                    ? d.orders.map((o) => (
                        <Link
                          key={o.orderId}
                          to={`/orders/${o.orderId}`}
                          className="fiscal-order-link"
                        >
                          #{o.internalNumber}
                          {o.externalOrderId && (
                            <small>{o.externalOrderId}</small>
                          )}
                        </Link>
                      ))
                    : "—"}
                </td>
                <td>{formatDateTime(d.authorizedAt ?? d.issuedAt)}</td>
                <td>
                  {canXml &&
                  d.accessKey &&
                  ["AUTHORIZED", "CANCELED"].includes(d.status) ? (
                    <button
                      disabled={busy === d.id}
                      onClick={() => void download(d)}
                    >
                      {busy === d.id ? "Baixando…" : "Baixar XML"}
                    </button>
                  ) : (
                    <small>
                      {d.status === "AUTHORIZED" && !canXml
                        ? "Sem permissão"
                        : "Indisponível"}
                    </small>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {loading && <p>Carregando notas…</p>}
        {!loading && !rows.length && (
          <p className="fiscal-empty">
            Nenhuma nota encontrada. As notas aparecem depois que o Omni
            consulta os pedidos no marketplace.
          </p>
        )}
      </div>
      <div className="fiscal-actions">
        <button disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
          Anterior
        </button>
        <span>
          Página {page} · {total} nota{total === 1 ? "" : "s"}
        </span>
        <button
          disabled={page * LIMIT >= total}
          onClick={() => setPage((p) => p + 1)}
        >
          Próxima
        </button>
      </div>
    </>
  );
}
