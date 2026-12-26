import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../../services/api";
import { IssuanceResult } from "../fiscal/IssuanceResult";
import { IssueInvoice, LastIssuanceRequest } from "../fiscal/IssuanceRequest";
import {
  capabilityLabel,
  checkIssuance,
  capabilityModeLabel,
  downloadFiscalXml,
  eventLabel,
  fiscalPermissions,
  fiscalStatusHelp,
  fiscalStatusLabel,
  formatAccessKey,
  formatDateTime,
  HOMOLOGATION_LABEL,
  orderFiscal,
  sourceLabel,
  syncOrderFiscal,
  type IssuanceOutcome,
  type IssuanceView,
  type OrderFiscalView,
} from "../fiscal/fiscal-documents";

const logisticLabel: Record<string, string> = {
  fulfillment: "Full",
  drop_off: "Agência",
  xd_drop_off: "Agência (cross docking)",
  xd_same_day: "Same day",
  cross_docking: "Coleta",
  self_service: "Flex",
};

/** Capabilities shown as guidance; only implemented API actions get buttons. */
const GUIDED = [
  "REQUEST_ISSUANCE",
  "DOWNLOAD_DANFE",
  "IMPORT_XML",
  "CANCEL_INVOICE",
  "CORRECTION_LETTER",
];

export function OrderFiscalSection({
  orderId,
  onChanged,
}: {
  orderId: string;
  onChanged: () => void;
}) {
  const [view, setView] = useState<OrderFiscalView | null>(null),
    [permissions, setPermissions] = useState<string[]>([]),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [lastCheck, setLastCheck] = useState<IssuanceView | null>(null),
    // Kept apart because reloading the order clears `error`.
    [issueError, setIssueError] = useState(""),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    void fiscalPermissions().then((p) => {
      if (!c.signal.aborted) setPermissions(p);
    });
    orderFiscal(orderId, c.signal)
      .then((v) => {
        setView(v);
        setError("");
      })
      .catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === "AbortError"))
          setError(
            e instanceof ApiError && e.status === 403
              ? "Você não tem permissão para ver os dados fiscais deste pedido."
              : e instanceof Error
                ? e.message
                : "Falha ao carregar a nota.",
          );
      });
    return () => c.abort();
  }, [orderId, revision]);
  const can = (p: string) => permissions.includes(p);

  async function sync() {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const r = await syncOrderFiscal(orderId);
      setNotice(
        r.outcome === "FOUND"
          ? `Nota encontrada: ${fiscalStatusLabel[r.fiscalStatus] ?? r.fiscalStatus}.`
          : r.outcome === "NOT_FOUND"
            ? "O marketplace ainda não tem nota para este pedido."
            : r.outcome === "UNSUPPORTED"
              ? "Este canal não permite consultar a nota pelo Omni."
              : `Não foi possível consultar: ${r.error?.message ?? "erro desconhecido"}${r.error?.retryable ? " Tente de novo em alguns minutos." : ""}`,
      );
      setRevision((n) => n + 1);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao consultar a nota.");
    } finally {
      setBusy(false);
    }
  }
  async function check() {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      setLastCheck(await checkIssuance(orderId));
      setIssueError("");
      setRevision((n) => n + 1);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao conferir o pedido.");
    } finally {
      setBusy(false);
    }
  }
  function issued(result: IssuanceOutcome) {
    setError("");
    setIssueError("");
    setNotice(
      result.outcome === "NOT_READY"
        ? "Nada foi enviado: a situação do pedido mudou. Veja o que falta."
        : "",
    );
    setLastCheck(result.outcome === "NOT_READY" ? result.view : null);
    setRevision((n) => n + 1);
    onChanged();
  }
  function issueFailed(message: string) {
    setNotice("");
    setIssueError(message);
    // The person must check again before another request.
    setLastCheck(null);
    setRevision((n) => n + 1);
  }
  async function download(doc: { id: string; accessKey: string | null }) {
    setBusy(true);
    setError("");
    try {
      await downloadFiscalXml(doc);
      setRevision((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao baixar o XML.");
    } finally {
      setBusy(false);
    }
  }

  if (!view)
    return (
      <section className="order-section wide order-fiscal">
        <h2>Fiscal</h2>
        {error ? (
          <p className="form-error">{error}</p>
        ) : (
          <p>Carregando situação fiscal…</p>
        )}
      </section>
    );
  const status = view.fiscal?.status ?? view.order.fiscalStatus;
  const main =
    view.documents.find((d) => d.id === view.fiscal?.documentId) ?? null;
  const others = view.documents.filter((d) => d.id !== main?.id);
  const canQuery =
    view.capabilities.QUERY_INVOICE?.implemented &&
    can("fiscal.documents.sync");
  const canXml =
    view.capabilities.DOWNLOAD_XML?.implemented &&
    can("fiscal.documents.download_xml");
  const canCheck =
    can("fiscal.documents.sync") &&
    view.channel?.channelCode === "MERCADO_LIVRE" &&
    view.logisticType !== "fulfillment" &&
    !["AUTHORIZED", "PROCESSING", "CANCELED"].includes(status);
  // The page may be reused for another order.
  const issuance = lastCheck?.order.id === orderId ? lastCheck : null;
  const attempt = view.issuance?.attempt ?? null;
  const xmlReady = (d: { status: string; accessKey: string | null }) =>
    !!d.accessKey && ["AUTHORIZED", "CANCELED"].includes(d.status);

  return (
    <section className="order-section wide order-fiscal">
      <div className="order-fiscal-head">
        <div>
          <h2>Fiscal</h2>
          <span className={`order-badge ${status}`}>
            {fiscalStatusLabel[status] ?? status}
          </span>
          <p className="muted">{fiscalStatusHelp[status]}</p>
        </div>
        <div className="order-actions">
          {canQuery && (
            <button disabled={busy} onClick={() => void sync()}>
              Consultar nota no marketplace
            </button>
          )}
          {canXml && main && xmlReady(main) && (
            <button disabled={busy} onClick={() => void download(main)}>
              Baixar XML
            </button>
          )}
        </div>
      </div>
      {view.documents.some((d) => d.environment === "HOMOLOGATION") && (
        <p className="order-issue WARNING">
          O marketplace tem uma nota emitida no ambiente de homologação da SEFAZ
          para este pedido. Ela não tem valor fiscal e não conta como nota do
          pedido.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p className="form-error">{error}</p>}
      {issueError && (
        <p className="order-issue ERROR" role="alert">
          {issueError}
        </p>
      )}

      {view.channel ? (
        <p>
          Canal: <strong>{view.channel.displayName}</strong> · Busca automática
          de notas{" "}
          {view.channel.invoicingStatus === "ENABLED"
            ? "ativada"
            : view.channel.invoicingStatus === "NOT_ENABLED"
              ? "desativada"
              : "indisponível"}
          {view.logisticType && (
            <>
              {" "}
              · Logística{" "}
              {logisticLabel[view.logisticType] ?? view.logisticType}
            </>
          )}
          {view.channel.invoicingStatus !== "ENABLED" && (
            <>
              {" "}
              · <Link to="/fiscal/channels">Configurar busca de notas</Link>
            </>
          )}
        </p>
      ) : (
        <p className="muted">
          Pedido sem canal de marketplace: a nota não é consultada pelo Omni.
        </p>
      )}

      {main ? (
        <dl className="order-fiscal-data">
          <div>
            <dt>Número / série</dt>
            <dd>
              {main.invoiceNumber ?? "—"} / {main.invoiceSeries ?? "—"}
            </dd>
          </div>
          <div>
            <dt>Autorizada em</dt>
            <dd>{formatDateTime(main.authorizedAt ?? main.issuedAt)}</dd>
          </div>
          <div>
            <dt>Protocolo</dt>
            <dd>{main.protocol ?? "—"}</dd>
          </div>
          <div className="wide">
            <dt>Chave de acesso</dt>
            <dd className="order-fiscal-key">
              {formatAccessKey(main.accessKey)}
            </dd>
          </div>
          {main.canceledAt && (
            <div>
              <dt>Cancelada em</dt>
              <dd>{formatDateTime(main.canceledAt)}</dd>
            </div>
          )}
          <div>
            <dt>XML</dt>
            <dd>
              {main.xmlStored
                ? "Armazenado no Omni"
                : xmlReady(main)
                  ? "Será baixado do marketplace"
                  : "Disponível após a autorização"}
            </dd>
          </div>
        </dl>
      ) : (
        <p>Nenhuma nota vinculada a este pedido.</p>
      )}
      {main?.lastErrorMessage && (
        <p className="order-issue ERROR">
          Retorno do marketplace: {main.lastErrorMessage}
        </p>
      )}
      {view.fiscal?.lastErrorMessage && (
        <p className="order-issue WARNING">
          Última consulta falhou ({view.fiscal.lastErrorCode}):{" "}
          {view.fiscal.lastErrorMessage}
        </p>
      )}
      <p className="muted">
        Última consulta: {formatDateTime(view.fiscal?.lastCheckedAt)}
      </p>

      {others.length > 0 && (
        <>
          <h3>Outros documentos</h3>
          <ul>
            {others.map((d) => (
              <li key={d.id}>
                {d.transactionType ?? "nota"} ·{" "}
                {fiscalStatusLabel[d.status] ?? d.status} · nº{" "}
                {d.invoiceNumber ?? "—"}
                {d.environment === "HOMOLOGATION" && (
                  <>
                    {" "}
                    <span className="order-badge PROCESSING">
                      {HOMOLOGATION_LABEL}
                    </span>
                  </>
                )}
                {canXml && xmlReady(d) && (
                  <>
                    {" "}
                    <button
                      className="link-button"
                      disabled={busy}
                      onClick={() => void download(d)}
                    >
                      XML
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {attempt && <LastIssuanceRequest attempt={attempt} />}

      {(canCheck || issuance) && (
        <div className="issuance-box">
          <h3>Este pedido pode ter nota?</h3>
          <p className="muted">
            O Omni confere o pedido no Mercado Livre e mostra o que falta.
            Conferir não emite nota.
          </p>
          {issuance && <IssuanceResult view={issuance} />}
          {canCheck && (
            <button disabled={busy} onClick={() => void check()}>
              {busy
                ? "Aguarde…"
                : issuance
                  ? "Conferir de novo"
                  : "Conferir pedido"}
            </button>
          )}
          {issuance?.canIssue &&
            issuance.invoice &&
            can("fiscal.documents.issue") && (
              <IssueInvoice
                orderId={orderId}
                invoice={issuance.invoice}
                disabled={busy}
                onDone={issued}
                onError={issueFailed}
              />
            )}
        </div>
      )}

      <h3>Ações no marketplace</h3>
      <p className="muted">
        {view.issuance?.enabled
          ? "O Omni não cancela nem corrige notas. Essas ações são feitas no marketplace:"
          : "O Omni não emite, cancela nem corrige notas. Essas ações são feitas no marketplace:"}
      </p>
      <ul className="order-fiscal-guidance">
        {GUIDED.map((op) => {
          const c = view.capabilities[op];
          // Issuing leaves this list once it is done on this page.
          if (!c || (op === "REQUEST_ISSUANCE" && c.implemented)) return null;
          return (
            <li key={op}>
              <strong>{capabilityLabel[op]}</strong>{" "}
              <span className="order-badge">
                {c.mode === "API" && !c.implemented
                  ? capabilityModeLabel.MANUAL
                  : capabilityModeLabel[c.mode]}
              </span>
              {c.guidance && <span> {c.guidance}</span>}
              {c.reference && (
                <>
                  {" "}
                  <a href={c.reference} target="_blank" rel="noreferrer">
                    Documentação
                  </a>
                </>
              )}
            </li>
          );
        })}
      </ul>

      {view.events.length > 0 && (
        <details>
          <summary>Histórico fiscal ({view.events.length})</summary>
          <ul>
            {view.events.map((e) => (
              <li key={e.id}>
                <strong>{formatDateTime(e.createdAt)}</strong> ·{" "}
                {sourceLabel[e.source] ?? e.source} ·{" "}
                {eventLabel[e.action] ?? e.action}
                {e.previousStatus && e.newStatus && (
                  <>
                    {" "}
                    ({fiscalStatusLabel[e.previousStatus] ??
                      e.previousStatus} →{" "}
                    {fiscalStatusLabel[e.newStatus] ?? e.newStatus})
                  </>
                )}
                {typeof e.details?.message === "string" && (
                  <small> · {e.details.message}</small>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
