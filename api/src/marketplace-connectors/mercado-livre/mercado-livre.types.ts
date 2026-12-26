export interface MercadoLivreTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
  user_id: number;
  refresh_token: string;
}
export interface MercadoLivreUserResponse {
  id: number;
  nickname: string;
  site_id: string;
  country_id: string;
  status?: { site_status?: string };
}
export interface MercadoLivreItemSearchResponse {
  seller_id: string | number;
  results: string[];
  paging: { total: number; offset: number; limit: number };
  scroll_id?: string;
}
export interface MercadoLivreVariation {
  id: number;
  available_quantity?: number;
  price?: number;
  attribute_combinations?: Array<{ id: string; value_name: string }>;
  attributes?: Array<{ id: string; value_name: string }>;
}
export interface MercadoLivreItem {
  id: string;
  title: string;
  status: string;
  sub_status?: string[];
  price: number;
  currency_id: string;
  available_quantity: number;
  sold_quantity: number;
  category_id: string;
  permalink?: string;
  thumbnail?: string;
  seller_id: number;
  seller_custom_field?: string;
  listing_type_id?: string;
  catalog_product_id?: string;
  warranty?: string;
  last_updated?: string;
  variations?: MercadoLivreVariation[];
  attributes?: Array<{ id: string; value_name?: string }>;
}
export interface MercadoLivreOrderSearchResponse {
  results: MercadoLivreOrder[];
  paging: { total: number; offset: number; limit: number };
}
export interface MercadoLivreOrder {
  id: number;
  status: string;
  date_created?: string | null;
  date_closed?: string | null;
  date_last_updated?: string | null;
  last_updated?: string | null;
  pack_id?: number | string | null;
  total_amount: number;
  currency_id: string;
  seller: { id: number };
  buyer?: { id: number; nickname?: string };
  shipping?: { id: number };
  payments?: Array<{ status: string }>;
  order_items: Array<{
    item: {
      id: string;
      title: string;
      variation_id?: number;
      seller_sku?: string;
    };
    quantity: number;
    unit_price: number;
    currency_id: string;
  }>;
}
export interface MercadoLivreShipment {
  last_updated?: string;
  status_history?: {
    date_shipped?: string;
    date_delivered?: string;
    date_returned?: string;
  };
  order_id?: number;
  id: number;
  status: string;
  substatus?: string;
  logistic?: { mode?: string | null; type?: string | null } | null;
  origin?: { sender_id?: number | null } | null;
  /** Old format; replaced by `logistic.type`. */
  logistic_type?: string;
  tracking_number?: string;
  tracking_method?: string;
  /** Old format; replaced by `origin.sender_id`. */
  sender_id?: number;
  receiver_id?: number;
  date_last_updated?: string;
  /** `buffering.date`: when the marketplace releases a held shipment. */
  lead_time?: { buffering?: { date?: string | null } | null } | null;
  shipping_option?: { estimated_delivery_time?: { date?: string } };
}

/** Faturador invoice (obtendo-nota-fiscal). Only fields Omni reads. */
export interface MercadoLivreInvoice {
  id?: string | number;
  status?: string | null;
  transaction_status?: string | null;
  invoice_number?: string | number | null;
  invoice_series?: string | number | null;
  issued_date?: string | null;
  pack_id?: string | number | null;
  attributes?: {
    invoice_key?: string | null;
    protocol?: string | null;
    authorization_date?: string | null;
    cancellation_date?: string | null;
    xml_location?: string | null;
    status_code?: string | number | null;
    status_description?: string | null;
    environment_type?: string | null;
  } | null;
  fiscal_data?: { transaction_type?: string | null } | null;
  items?: Array<{ external_order_id?: string | number | null }> | null;
  errors?: Array<{
    code?: string | number | null;
    description?: string | null;
  }> | null;
}

/** The invoice, or the reason why it was not created. */
export type MercadoLivreIssuanceAnswer = MercadoLivreInvoice & {
  error_code?: string | number | null;
  message?: string | null;
};
