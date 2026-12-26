import { formatDateTime, type IssuanceView } from "./fiscal-documents";
import "./issuance.css";

const situationLabel: Record<IssuanceView["situation"], string> = {
  READY: "Pronto para nota",
  BLOCKED: "Falta resolver",
  WAITING: "Aguardando liberação",
  TO_CHECK: "Falta conferir",
  NOT_APPLICABLE: "Não precisa emitir",
};
const mark = {
  OK: "✓",
  BLOCKED: "✕",
  WAITING: "◷",
  PENDING: "○",
  UNKNOWN: "?",
};
const markLabel = {
  OK: "Certo",
  BLOCKED: "Falta resolver",
  WAITING: "Aguardando o Mercado Livre",
  PENDING: "Falta conferir",
  UNKNOWN: "Não foi possível conferir",
};

/** What is right and what is missing before an invoice could be requested. */
export function IssuanceResult({ view }: { view: IssuanceView }) {
  return (
    <div className="issuance">
      <span className={`issuance-badge ${view.situation}`}>
        {situationLabel[view.situation]}
      </span>
      <ul>
        {view.checks.map((c) => (
          <li key={c.code} className={c.status}>
            <span role="img" aria-label={markLabel[c.status]}>
              {mark[c.status]}
            </span>
            <div>
              {c.status === "UNKNOWN" && "Não foi possível conferir. "}
              {c.message}
              {c.details.length > 0 && (
                <ul className="issuance-details">
                  {c.details.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ul>
      {view.checkedAt && (
        <small>Conferido em {formatDateTime(view.checkedAt)}</small>
      )}
    </div>
  );
}
