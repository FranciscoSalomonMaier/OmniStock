const LISTING_STATUS_MESSAGES: Record<string, string> = {
  paused: 'Anúncio pausado no Mercado Livre. Reative por lá e valide de novo.',
  under_review: 'O Mercado Livre está revisando este anúncio.',
  inactive: 'Anúncio inativo no Mercado Livre. Verifique o motivo por lá.',
  payment_required:
    'O Mercado Livre aguarda um pagamento para ativar este anúncio.',
  not_yet_active: 'Este anúncio ainda não foi ativado no Mercado Livre.',
};

export function listingStatusMessage(status: string, subStatus: string[]) {
  if (status === 'paused' && subStatus.includes('out_of_stock'))
    return 'Anúncio pausado no Mercado Livre por falta de estoque. Reponha o estoque e valide de novo.';
  return (
    LISTING_STATUS_MESSAGES[status] ?? `O anúncio está com status ${status}.`
  );
}

export function refreshFailureMessage(code: string, lastSyncedAt: Date) {
  const date = lastSyncedAt.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
  return ['REAUTH_REQUIRED', 'INVALID_CREDENTIALS'].includes(code)
    ? `Não foi possível consultar o Mercado Livre: reconecte a conta em Integrações. Último dado: ${date}.`
    : `Não foi possível consultar o Mercado Livre agora. Tente de novo em alguns minutos. Último dado: ${date}.`;
}
