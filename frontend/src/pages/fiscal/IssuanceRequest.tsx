import { useState } from "react";
import { ConfirmModal } from "../../components/feedback/ConfirmModal";
import { ApiError } from "../../services/api";
import {
  formatDateTime,
  formatMoney,
  issueOrderInvoice,
  type IssuanceAttempt,
  type IssuanceOutcome,
  type IssuancePreview,
} from "./fiscal-documents";
import "./issuance.css";

const attemptLabel: Record<IssuanceAttempt["status"], string> = {
  SENDING: "Enviando",
  PROCESSING: "Aguardando a SEFAZ",
  UNCERTAIN: "Sem confirmação",
  AUTHORIZED: "Nota autorizada",
  REJECTED: "Rejeitada pela SEFAZ",
  REFUSED: "Recusada pelo Mercado Livre",
};
const attemptHelp: Record<IssuanceAttempt["status"], string> = {
  SENDING: "O pedido está sendo enviado ao Mercado Livre.",
  PROCESSING:
    "A nota foi criada. O Omni consulta sozinho até a SEFAZ responder.",
  UNCERTAIN:
    "O Mercado Livre não confirmou se a nota foi criada. O Omni não envia de novo e continua consultando. Confira esta venda no painel do Mercado Livre; se a nota não existir, emita por lá.",
  AUTHORIZED: "A nota foi emitida pelo Omni.",
  REJECTED:
    "Corrija os dados indicados e emita de novo no painel do Mercado Livre.",
  REFUSED: "Nenhuma nota foi criada. Corrija o que falta e confira de novo.",
};

/** The last time someone asked Omni to issue this order's invoice. */
export function LastIssuanceRequest({ attempt }: { attempt: IssuanceAttempt }) {
  return (
    <div className="issuance-box" role="status">
      <h3>Emissão pelo Omni</h3>
      <span className={`issuance-badge attempt-${attempt.status}`}>
        {attemptLabel[attempt.status]}
      </span>
      <p>{attemptHelp[attempt.status]}</p>
      {attempt.errorMessage && attempt.status !== "AUTHORIZED" && (
        <p>
          Motivo: {attempt.errorMessage}
          {attempt.errorCode && <small> ({attempt.errorCode})</small>}
        </p>
      )}
      <p className="muted">
        Pedida por {attempt.requestedBy} em{" "}
        {formatDateTime(attempt.requestedAt)}
      </p>
    </div>
  );
}

/**
 * Asks for confirmation and requests the invoice once. The server repeats the
 * check and refuses if anything differs from what is confirmed here.
 */
export function IssueInvoice({
  orderId,
  invoice,
  disabled,
  onDone,
  onError,
}: {
  orderId: string;
  invoice: IssuancePreview;
  disabled: boolean;
  onDone: (result: IssuanceOutcome) => void;
  onError: (message: string) => void;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false);

  async function issue() {
    setBusy(true);
    try {
      onDone(
        await issueOrderInvoice(orderId, {
          orderIds: invoice.orders.map((o) => o.id),
          totalAmount: invoice.totalAmount,
        }),
      );
    } catch (e) {
      // Without an answer from the server the invoice may have been issued.
      onError(
        e instanceof ApiError && e.status >= 400 && e.status < 500
          ? e.message
          : "Não houve resposta do Omni e a nota pode ter sido emitida. Não emita de novo: atualize a página e veja a situação do pedido.",
      );
    } finally {
      setBusy(false);
      setOpen(false);
    }
  }

  const many = invoice.orders.length > 1;
  return (
    <>
      <button disabled={disabled || busy} onClick={() => setOpen(true)}>
        Emitir nota
      </button>
      <ConfirmModal
        open={open}
        title="Emitir a nota desta venda?"
        confirmLabel="Emitir nota"
        busy={busy}
        onCancel={() => setOpen(false)}
        onConfirm={() => void issue()}
      >
        <div className="issuance-confirm">
          <dl>
            <div>
              <dt>{many ? "Pedidos (uma só nota)" : "Pedido"}</dt>
              <dd>
                {invoice.orders.map((o) => (
                  <div key={o.id}>
                    #{o.internalNumber} · {o.externalOrderId}
                    {many && ` · ${formatMoney(o.totalAmount)}`}
                  </div>
                ))}
              </dd>
            </div>
            <div>
              <dt>Itens</dt>
              <dd>
                {invoice.items.map((i, n) => (
                  <div key={n}>
                    {Number(i.quantity).toLocaleString("pt-BR")} × {i.name}{" "}
                    <small>({i.sku})</small>
                  </div>
                ))}
              </dd>
            </div>
            <div>
              <dt>Valor</dt>
              <dd>
                <strong>{formatMoney(invoice.totalAmount)}</strong>
              </dd>
            </div>
          </dl>
          <p className="order-issue WARNING">
            É uma nota fiscal de verdade, enviada à SEFAZ pelo Mercado Livre.
            Para cancelar, só pelo painel do Mercado Livre.
          </p>
        </div>
      </ConfirmModal>
    </>
  );
}
