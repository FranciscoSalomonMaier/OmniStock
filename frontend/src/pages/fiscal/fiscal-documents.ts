import { apiRequest } from "../../services/api";

export type FiscalStatus =
  | "NOT_ISSUED"
  | "PENDING"
  | "WAITING_MARKETPLACE"
  | "PROCESSING"
  | "AUTHORIZED"
  | "REJECTED"
  | "CANCELED"
  | "ERROR";

export const fiscalStatusLabel: Record<string, string> = {
  NOT_ISSUED: "Sem nota",
  PENDING: "Pendente",
  WAITING_MARKETPLACE: "Aguardando marketplace",
  PROCESSING: "Em processamento",
  AUTHORIZED: "Autorizada",
  REJECTED: "Rejeitada",
  CANCELED: "Cancelada",
  ERROR: "Erro",
};

/** Plain-language explanation shown next to the status of an order. */
export const fiscalStatusHelp: Record<string, string> = {
  NOT_ISSUED: "O Omni ainda não consultou a nota deste pedido.",
  PENDING: "Pedido pronto para faturamento. A nota ainda não foi encontrada.",
  WAITING_MARKETPLACE:
    "O marketplace ainda não tem nota para este pedido. Ela é emitida pelo faturador do marketplace ou no painel dele.",
  PROCESSING: "A nota foi criada no marketplace e aguarda a SEFAZ.",
  AUTHORIZED: "Nota autorizada pela SEFAZ.",
  REJECTED:
    "A nota foi rejeitada. Corrija os dados indicados e emita de novo no painel do marketplace.",
  CANCELED: "A nota foi cancelada.",
  ERROR: "Não foi possível consultar a nota. Veja o último erro.",
};

export const capabilityLabel: Record<string, string> = {
  QUERY_INVOICE: "Consultar nota",
  DOWNLOAD_XML: "Baixar XML",
  DOWNLOAD_DANFE: "Baixar DANFE",
  PREPARE_FISCAL_DATA: "Dados fiscais dos anúncios",
  REQUEST_ISSUANCE: "Emitir nota",
  IMPORT_XML: "Importar XML externo",
  CANCEL_INVOICE: "Cancelar nota",
  CORRECTION_LETTER: "Carta de correção",
};

export const capabilityModeLabel: Record<string, string> = {
  API: "Pelo Omni",
  AUTOMATIC: "Automático no marketplace",
  MANUAL: "No painel do marketplace",
  UNSUPPORTED: "Indisponível",
};

export const eventLabel: Record<string, string> = {
  NOT_FOUND: "Consulta: sem nota no marketplace",
  QUERIED: "Consulta sem mudança",
  STATUS_CHANGED: "Situação alterada",
  REGRESSION_IGNORED: "Resposta antiga ignorada",
  QUERY_FAILED: "Falha na consulta",
  XML_STORED: "XML armazenado",
  XML_NOT_AVAILABLE: "XML ainda indisponível",
  XML_DOWNLOAD_FAILED: "Falha ao baixar o XML",
  XML_INVALID: "XML recusado na validação",
  XML_STORAGE_FAILED: "Falha ao armazenar o XML",
  XML_INTEGRITY_FAILED: "XML armazenado com problema; baixado de novo",
  XML_DOWNLOADED: "XML baixado por usuário",
  ISSUE_REQUESTED: "Nota pedida ao Mercado Livre",
  ISSUE_ANSWERED: "Mercado Livre criou a nota",
  ISSUE_REFUSED: "Mercado Livre recusou o pedido; nenhuma nota criada",
  ISSUE_UNCERTAIN: "Mercado Livre não confirmou a nota",
  HOMOLOGATION_WITHDRAWN:
    "Nota de homologação da SEFAZ desconsiderada (sem valor fiscal)",
};

export const sourceLabel: Record<string, string> = {
  MANUAL: "Manual",
  RECONCILIATION: "Automático",
  BILLING_OUTBOX: "Faturamento",
  BACKFILL: "Busca de notas antigas",
  ISSUANCE_CHECK: "Conferência para emitir",
  ISSUANCE: "Emissão pelo Omni",
};

export interface FiscalCapability {
  mode: "API" | "AUTOMATIC" | "MANUAL" | "UNSUPPORTED";
  implemented: boolean;
  guidance: string | null;
  reference: string | null;
}

export interface FiscalDocumentView {
  id: string;
  connectionId: string;
  provider: string;
  origin: string;
  externalInvoiceId: string;
  transactionType: string | null;
  status: FiscalStatus;
  environment: "PRODUCTION" | "HOMOLOGATION" | "UNKNOWN";
  externalStatus: string | null;
  invoiceNumber: string | null;
  invoiceSeries: string | null;
  accessKey: string | null;
  protocol: string | null;
  issuedAt: string | null;
  authorizedAt: string | null;
  canceledAt: string | null;
  xmlAvailable: boolean;
  xmlStored: boolean;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  lastCheckedAt: string | null;
  orders?: Array<{
    orderId: string;
    internalNumber: string;
    externalOrderId: string | null;
  }>;
}

/** The last request to issue the order's invoice through Omni. */
export interface IssuanceAttempt {
  id: string;
  status:
    | "SENDING"
    | "PROCESSING"
    | "UNCERTAIN"
    | "AUTHORIZED"
    | "REJECTED"
    | "REFUSED";
  requestedAt: string;
  requestedBy: string;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface OrderFiscalView {
  order: { id: string; fiscalStatus: FiscalStatus; invoicedAt: string | null };
  fiscal: {
    status: FiscalStatus;
    documentId: string | null;
    invoiceNumber: string | null;
    invoiceSeries: string | null;
    accessKey: string | null;
    issuedAt: string | null;
    lastCheckedAt: string | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
  } | null;
  channel: {
    connectionId: string;
    displayName: string;
    channelCode: string;
    provider: string;
    invoicingStatus: string;
    invoicingStatusSource?: "DECLARED" | "DEFAULT";
  } | null;
  logisticType: string | null;
  capabilities: Record<string, FiscalCapability>;
  /** Missing while the server still runs the previous version. */
  issuance?: { enabled: boolean; attempt: IssuanceAttempt | null };
  documents: FiscalDocumentView[];
  events: Array<{
    id: string;
    documentId: string | null;
    source: string;
    action: string;
    previousStatus: string | null;
    newStatus: string | null;
    details: Record<string, unknown> | null;
    createdAt: string;
  }>;
}

export interface SyncResult {
  outcome: "FOUND" | "NOT_FOUND" | "ERROR" | "UNSUPPORTED";
  fiscalStatus: FiscalStatus;
  error: { code: string; message: string; retryable: boolean } | null;
}

export interface IssuanceCheck {
  code:
    | "PAYMENT"
    | "CHANNEL"
    | "SHIPMENT"
    | "RELEASE"
    | "INVOICE"
    | "CART"
    | "LISTINGS";
  status: "OK" | "BLOCKED" | "WAITING" | "PENDING" | "UNKNOWN";
  message: string;
  details: string[];
}
/** What one invoice covers, for the person to confirm. */
export interface IssuancePreview {
  orders: Array<{
    id: string;
    internalNumber: string;
    externalOrderId: string;
    totalAmount: string;
  }>;
  items: Array<{ sku: string; name: string; quantity: string }>;
  totalAmount: string;
}
export interface IssuanceView {
  order: {
    id: string;
    internalNumber: string;
    externalOrderId: string | null;
    packId: string | null;
    account: string | null;
    totalAmount: string;
    purchasedAt: string | null;
    fiscalStatus: FiscalStatus;
    logisticType: string | null;
  };
  situation: "READY" | "BLOCKED" | "WAITING" | "TO_CHECK" | "NOT_APPLICABLE";
  checks: IssuanceCheck[];
  checkedAt: string | null;
  invoice?: IssuancePreview | null;
  /** Ready and with issuing turned on for the account. */
  canIssue?: boolean;
}
export type IssuanceOutcome =
  | { outcome: "NOT_READY"; view: IssuanceView }
  | {
      outcome: IssuanceAttempt["status"];
      attempt: IssuanceAttempt | null;
    };

export const listWithoutInvoice = (page: number, limit: number) =>
  apiRequest<{
    data: IssuanceView[];
    meta: { total: number; page: number; limit: number };
  }>(`/fiscal/issuance?page=${page}&limit=${limit}`);

/** Reads the marketplace and tells what is missing. Never issues. */
export const checkIssuance = (orderId: string) =>
  apiRequest<IssuanceView>(`/fiscal/orders/${orderId}/issuance-check`, {
    method: "POST",
  });

/** Issues a real invoice. Never repeat it without reading the order again. */
export const issueOrderInvoice = (
  orderId: string,
  confirmed: { orderIds: string[]; totalAmount: string },
) =>
  apiRequest<IssuanceOutcome>(`/fiscal/orders/${orderId}/issue`, {
    method: "POST",
    body: JSON.stringify(confirmed),
  });

export const fiscalPermissions = () =>
  apiRequest<string[]>("/fiscal/permissions").catch(() => [] as string[]);

export const orderFiscal = (orderId: string, signal?: AbortSignal) =>
  apiRequest<OrderFiscalView>(`/fiscal/orders/${orderId}`, { signal });

export const syncOrderFiscal = (orderId: string) =>
  apiRequest<SyncResult>(`/fiscal/orders/${orderId}/sync`, { method: "POST" });

export const listFiscalDocuments = (query: URLSearchParams) =>
  apiRequest<{
    data: FiscalDocumentView[];
    meta: { total: number; page: number; limit: number };
  }>(`/fiscal/documents?${query.toString()}`);

/** Authenticated download; the file never gets a public URL. */
export async function downloadFiscalXml(doc: {
  id: string;
  accessKey: string | null;
}) {
  const xml = await apiRequest<string>(`/fiscal/documents/${doc.id}/xml`);
  const url = URL.createObjectURL(
    new Blob([xml], { type: "application/xml;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `NFe${doc.accessKey ?? doc.id}.xml`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const formatDateTime = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString("pt-BR") : "—";

export const formatMoney = (value: string) =>
  Number(value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Groups the 44-digit key in blocks of four for reading. */
export const formatAccessKey = (key: string | null) =>
  key ? key.replace(/(\d{4})(?=\d)/g, "$1 ") : "—";

export const HOMOLOGATION_LABEL = "Homologação (sem valor fiscal)";
