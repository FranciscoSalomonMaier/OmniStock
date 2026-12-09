export interface OrderListItem {
  id: string;
  internalNumber: string;
  externalOrderId: string | null;
  marketplacePackId: string | null;
  source: string;
  channelName: string | null;
  connectionName: string | null;
  customerName: string | null;
  itemsCount: number;
  totalQuantity: string;
  totalAmount: string;
  currency: string;
  orderStatus: string;
  paymentStatus: string;
  shippingStatus: string;
  fiscalStatus: string;
  processingStatus: string;
  stockHandled?: boolean;
  issuesCount: number;
  purchasedAt: string | null;
  updatedAt: string;
}
export interface OrderDetails extends OrderListItem {
  externalOrderNumber: string | null;
  itemsSubtotal: string;
  shippingAmount: string;
  discountAmount: string;
  commissionAmount: string | null;
  commissionStatus: string;
  otherFeesAmount: string;
  paidAmount: string;
  refundedAmount: string;
  customer: {
    name: string;
    email: string | null;
    phone: string | null;
    document: string | null;
  } | null;
  addresses: Array<Record<string, string | null>>;
  items: Array<{
    id: string;
    skuSnapshot: string;
    nameSnapshot: string;
    quantity: string;
    unitPrice: string;
    discountAmount: string;
    netAmount: string;
    currency: string;
    productId: string | null;
    externalItemId: string | null;
    components: Array<{
      id: string;
      productId: string;
      productName: string;
      quantityPerBundle: string;
      quantityConsumed: string;
    }>;
    inventoryReservationId: string | null;
    inventory: {
      quantity: string;
      reservedQuantity: string;
      availableQuantity: string;
    } | null;
  }>;
  payments: Array<Record<string, string | null>>;
  shipments: Array<Record<string, string | null>>;
  fiscal: Record<string, string | null> | null;
  issues: Array<{
    id: string;
    code: string;
    severity: string;
    message: string;
    status: string;
    createdAt: string;
  }>;
  history: Array<{
    id: string;
    source: string;
    previousOrderStatus: string | null;
    newOrderStatus: string;
    reason: string | null;
    occurredAt: string;
  }>;
}
export interface OrderPage {
  data: OrderListItem[];
  meta: { page: number; limit: number; total: number; totalPages: number };
}
