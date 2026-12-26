import { useEffect, useState } from "react";
import { apiRequest } from "../../services/api";
import {
  capabilityLabel,
  capabilityModeLabel,
  formatDateTime,
  type FiscalCapability,
} from "./fiscal-documents";

interface ChannelView {
  connectionId: string;
  displayName: string;
  externalAccountId: string | null;
  connectionStatus: string;
  channelCode: string;
  provider: string;
  invoicingStatus: "UNKNOWN" | "ENABLED" | "NOT_ENABLED";
  invoicingStatusSource: "DECLARED" | "DEFAULT";
  notes: string | null;
  declaredAt: string | null;
  version: number | null;
  /** Missing while the server still runs the previous version. */
  issuance?: { available: boolean; enabled: boolean };
  capabilities: Record<string, FiscalCapability>;
}
interface ProductRow {
  productId: string;
  sku: string;
  name: string;
  kind: "PRODUCT" | "KIT";
  listings: number;
  complete: boolean;
  errors: Array<{ code: string; message: string }>;
  warnings: Array<{ code: string; message: string }>;
}
/** Only channels whose invoice lookup the Omni implements can be switched. */
const lookupAvailable = (c: ChannelView) =>
  Boolean(c.capabilities.QUERY_INVOICE?.implemented);
function lookupLabel(c: ChannelView) {
  if (!lookupAvailable(c)) return "Indisponível neste canal";
  if (c.invoicingStatus === "ENABLED")
    return c.invoicingStatusSource === "DEFAULT"
      ? "Ativada (padrão)"
      : "Ativada";
  return "Desativada";
}
const channelLabel: Record<string, string> = {
  MERCADO_LIVRE: "Mercado Livre",
  SHOPEE: "Shopee",
  AMAZON: "Amazon",
  MAGALU: "Magalu",
};
const connectionLabel: Record<string, string> = {
  CONNECTED: "conectada",
  DISCONNECTED: "desconectada",
  REAUTH_REQUIRED: "precisa reconectar",
};
const LOGISTICS: Array<[string, string]> = [
  ["", "Envio padrão"],
  ["fulfillment", "Full"],
  ["drop_off", "Agência (drop off)"],
  ["xd_drop_off", "Agência (cross docking)"],
  ["cross_docking", "Coleta"],
];

/** Automatic invoice lookup per account, capabilities and product data gaps. */
export function FiscalChannelsPanel({
  permissions,
  onError,
  onSaved,
}: {
  permissions: string[];
  onError: (e: unknown) => void;
  onSaved: (message: string) => void;
}) {
  const [logisticType, setLogisticType] = useState(""),
    [channels, setChannels] = useState<ChannelView[]>([]),
    [editing, setEditing] = useState<{
      channel: ChannelView;
      invoicingStatus: string;
      notes: string;
      reason: string;
    } | null>(null),
    [issuing, setIssuing] = useState<{
      channel: ChannelView;
      reason: string;
    } | null>(null),
    [products, setProducts] = useState<ProductRow[]>([]),
    [summary, setSummary] = useState<{
      linkedProducts: number;
      incomplete: number;
      kits: number;
    } | null>(null),
    [onlyIncomplete, setOnlyIncomplete] = useState(true),
    [page, setPage] = useState(1),
    [total, setTotal] = useState(0),
    [revision, setRevision] = useState(0);
  const canManage = permissions.includes("fiscal.channels.manage");
  const canProducts = permissions.includes("fiscal.products.read");

  useEffect(() => {
    let alive = true;
    const q = logisticType ? `?logisticType=${logisticType}` : "";
    apiRequest<{ data: ChannelView[] }>(`/fiscal/channels${q}`)
      .then((r) => alive && setChannels(r.data))
      .catch((e: unknown) => alive && onError(e));
    return () => {
      alive = false;
    };
  }, [logisticType, revision, onError]);

  useEffect(() => {
    if (!canProducts) return;
    let alive = true;
    apiRequest<{
      data: ProductRow[];
      meta: { total: number };
      summary: { linkedProducts: number; incomplete: number; kits: number };
    }>(
      `/fiscal/marketplace-products?page=${page}&limit=20&onlyIncomplete=${onlyIncomplete}`,
    )
      .then((r) => {
        if (!alive) return;
        setProducts(r.data);
        setTotal(r.meta.total);
        setSummary(r.summary);
      })
      .catch((e: unknown) => alive && onError(e));
    return () => {
      alive = false;
    };
  }, [canProducts, onlyIncomplete, page, onError]);

  async function save() {
    if (!editing) return;
    try {
      await apiRequest(`/fiscal/channels/${editing.channel.connectionId}`, {
        method: "PUT",
        body: JSON.stringify({
          invoicingStatus: editing.invoicingStatus,
          notes: editing.notes.trim() || null,
          reason: editing.reason.trim(),
          ...(editing.channel.version
            ? { expectedVersion: editing.channel.version }
            : {}),
        }),
      });
      setEditing(null);
      setRevision((n) => n + 1);
      onSaved("Busca automática de notas atualizada.");
    } catch (e) {
      onError(e);
    }
  }

  async function saveIssuing() {
    if (!issuing) return;
    const { channel } = issuing;
    const enabled = !channel.issuance?.enabled;
    try {
      await apiRequest(`/fiscal/channels/${channel.connectionId}/issuance`, {
        method: "PUT",
        body: JSON.stringify({
          enabled,
          reason: issuing.reason.trim(),
          ...(channel.version ? { expectedVersion: channel.version } : {}),
        }),
      });
      setIssuing(null);
      setRevision((n) => n + 1);
      onSaved(
        enabled
          ? "Emissão de notas pelo Omni ligada nesta conta."
          : "Emissão de notas pelo Omni desligada nesta conta.",
      );
    } catch (e) {
      onError(e);
    }
  }

  return (
    <>
      <p>
        Nas contas do Mercado Livre, o Omni busca sozinho as notas emitidas pelo
        Faturador do marketplace e guarda o XML. A busca vem ativada; desative
        numa conta que emite as notas por outro sistema (ERP próprio ou
        contador). A busca só consulta: nada é emitido ou alterado no
        marketplace.
      </p>
      <label className="fiscal-inline">
        Ver capacidades para a logística
        <select
          value={logisticType}
          onChange={(e) => setLogisticType(e.target.value)}
        >
          {LOGISTICS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {channels.map((c) => (
        <article className="fiscal-card" key={c.connectionId}>
          <div className="fiscal-card-head">
            <div>
              <strong>{c.displayName}</strong>
              <small>
                {channelLabel[c.channelCode] ?? c.channelCode} · conta{" "}
                {c.externalAccountId ?? "—"} ·{" "}
                {connectionLabel[c.connectionStatus] ?? c.connectionStatus}
              </small>
            </div>
          </div>
          <section className="fiscal-autolookup">
            <div>
              <strong>Busca automática de notas</strong>{" "}
              <span
                className={`fiscal-badge ${c.invoicingStatus === "ENABLED" ? "" : "homologation"}`}
              >
                {lookupLabel(c)}
              </span>
            </div>
            <small>
              {!lookupAvailable(c)
                ? "O Omni ainda não consulta notas deste canal."
                : c.invoicingStatus === "ENABLED"
                  ? "A cada 15 minutos o Omni procura as notas dos pedidos pagos dos últimos 30 dias desta conta."
                  : "O Omni não procura notas desta conta. Ainda dá para consultar um pedido pelo botão na tela do pedido."}
              {c.invoicingStatusSource === "DECLARED" && c.declaredAt
                ? ` Alterado em ${formatDateTime(c.declaredAt)}${c.notes ? ` · ${c.notes}` : ""}.`
                : ""}
            </small>
            {canManage &&
              lookupAvailable(c) &&
              editing?.channel.connectionId !== c.connectionId && (
                <button
                  onClick={() => {
                    setIssuing(null);
                    setEditing({
                      channel: c,
                      invoicingStatus:
                        c.invoicingStatus === "ENABLED"
                          ? "NOT_ENABLED"
                          : "ENABLED",
                      notes: c.notes ?? "",
                      reason: "",
                    });
                  }}
                >
                  {c.invoicingStatus === "ENABLED"
                    ? "Desativar nesta conta"
                    : "Ativar nesta conta"}
                </button>
              )}
          </section>
          {c.issuance && c.channelCode === "MERCADO_LIVRE" && (
            <section className="fiscal-autolookup">
              <div>
                <strong>Emissão de notas pelo Omni</strong>{" "}
                <span
                  className={`fiscal-badge ${c.issuance.enabled ? "" : "homologation"}`}
                >
                  {c.issuance.enabled ? "Ligada" : "Desligada"}
                </span>
              </div>
              <small>
                {c.issuance.enabled
                  ? "Quem tem permissão pode emitir a nota na tela do pedido, uma de cada vez e com confirmação. Nada é emitido sozinho."
                  : c.issuance.available
                    ? "Nenhuma nota é emitida pelo Omni nesta conta. As notas continuam sendo emitidas no Mercado Livre."
                    : "A emissão ainda não foi liberada no servidor. As notas continuam sendo emitidas no Mercado Livre."}
              </small>
              {canManage &&
                (c.issuance.available || c.issuance.enabled) &&
                issuing?.channel.connectionId !== c.connectionId && (
                  <button
                    onClick={() => {
                      setEditing(null);
                      setIssuing({ channel: c, reason: "" });
                    }}
                  >
                    {c.issuance.enabled
                      ? "Desligar nesta conta"
                      : "Ligar nesta conta"}
                  </button>
                )}
            </section>
          )}
          {issuing?.channel.connectionId === c.connectionId && (
            <form
              className="fiscal-grid"
              onSubmit={(e) => {
                e.preventDefault();
                void saveIssuing();
              }}
            >
              <p>
                {c.issuance?.enabled
                  ? "Desligar a emissão de notas pelo Omni nesta conta."
                  : "Ligar a emissão nesta conta. As notas emitidas pelo Omni são de verdade e vão para a SEFAZ."}
              </p>
              <label>
                Justificativa (obrigatória)
                <input
                  required
                  maxLength={500}
                  value={issuing.reason}
                  onChange={(e) =>
                    setIssuing({ ...issuing, reason: e.target.value })
                  }
                />
              </label>
              <div className="fiscal-actions">
                <button
                  className="primary"
                  type="submit"
                  disabled={!issuing.reason.trim()}
                >
                  {c.issuance?.enabled ? "Desligar" : "Ligar"}
                </button>
                <button type="button" onClick={() => setIssuing(null)}>
                  Cancelar
                </button>
              </div>
            </form>
          )}
          <ul className="fiscal-capabilities">
            {Object.entries(c.capabilities).map(([op, cap]) => (
              <li key={op}>
                <strong>{capabilityLabel[op] ?? op}</strong>{" "}
                <span className="fiscal-badge">
                  {cap.mode === "API" && !cap.implemented
                    ? "Ainda não disponível no Omni"
                    : capabilityModeLabel[cap.mode]}
                </span>
                {cap.guidance && <small>{cap.guidance}</small>}
              </li>
            ))}
          </ul>
          {editing?.channel.connectionId === c.connectionId && (
            <form
              className="fiscal-grid"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <p>
                {editing.invoicingStatus === "ENABLED"
                  ? "Ativar a busca automática de notas nesta conta."
                  : "Desativar a busca automática de notas nesta conta. Use quando ela emite as notas fora do Faturador do marketplace."}
              </p>
              <label>
                Observação
                <input
                  maxLength={500}
                  value={editing.notes}
                  onChange={(e) =>
                    setEditing({ ...editing, notes: e.target.value })
                  }
                />
              </label>
              <label>
                Justificativa (obrigatória)
                <input
                  required
                  maxLength={500}
                  value={editing.reason}
                  onChange={(e) =>
                    setEditing({ ...editing, reason: e.target.value })
                  }
                />
              </label>
              <div className="fiscal-actions">
                <button
                  className="primary"
                  type="submit"
                  disabled={!editing.reason.trim()}
                >
                  {editing.invoicingStatus === "ENABLED"
                    ? "Ativar"
                    : "Desativar"}
                </button>
                <button type="button" onClick={() => setEditing(null)}>
                  Cancelar
                </button>
              </div>
            </form>
          )}
        </article>
      ))}
      {!channels.length && (
        <p className="fiscal-empty">Nenhuma conta de marketplace conectada.</p>
      )}

      {canProducts && (
        <>
          <h2>Dados fiscais dos produtos anunciados no Mercado Livre</h2>
          <p>
            O faturador exige NCM, origem e, no Simples Nacional, CSOSN em cada
            SKU. Esta lista só aponta o que falta no Omni; o cadastro no anúncio
            é feito no painel do Mercado Livre, com validação do contador.
          </p>
          {summary && (
            <div className="fiscal-cards">
              <article>
                <small>Produtos vinculados</small>
                <strong>{summary.linkedProducts}</strong>
              </article>
              <article>
                <small>Com pendências</small>
                <strong>{summary.incomplete}</strong>
              </article>
              <article>
                <small>Kits</small>
                <strong>{summary.kits}</strong>
              </article>
            </div>
          )}
          <label className="fiscal-check">
            <input
              type="checkbox"
              checked={onlyIncomplete}
              onChange={(e) => {
                setOnlyIncomplete(e.target.checked);
                setPage(1);
              }}
            />
            Mostrar só produtos com pendências
          </label>
          <div className="fiscal-table">
            <table>
              <thead>
                <tr>
                  <th>Produto</th>
                  <th>Anúncios</th>
                  <th>Impedimentos</th>
                  <th>Avisos</th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p.productId}>
                    <td>
                      <strong>{p.name}</strong>
                      <small>
                        {p.sku}
                        {p.kind === "KIT" ? " · Kit" : ""}
                      </small>
                    </td>
                    <td>{p.listings}</td>
                    <td>
                      {p.errors.length ? (
                        <ul>
                          {p.errors.map((e) => (
                            <li key={e.code}>{e.message}</li>
                          ))}
                        </ul>
                      ) : (
                        "Nenhum"
                      )}
                    </td>
                    <td>
                      {p.warnings.length ? (
                        <ul>
                          {p.warnings.map((e) => (
                            <li key={e.code}>{e.message}</li>
                          ))}
                        </ul>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!products.length && (
              <p className="fiscal-empty">Nenhum produto nesta lista.</p>
            )}
          </div>
          <div className="fiscal-actions">
            <button disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
              Anterior
            </button>
            <span>Página {page}</span>
            <button
              disabled={page * 20 >= total}
              onClick={() => setPage((p) => p + 1)}
            >
              Próxima
            </button>
          </div>
        </>
      )}
    </>
  );
}
