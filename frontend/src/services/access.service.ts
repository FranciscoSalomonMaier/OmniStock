import { apiRequest } from './api'
import type { AccessInvite, AccessStatus, AccessUser } from '../types/access'

export const accessService = {
  users: () => apiRequest<AccessUser[]>('/admin/access/users'),
  setStatus: (id: string, status: Exclude<AccessStatus, 'PENDING'>) =>
    apiRequest<{ id: string; accessStatus: AccessStatus }>(`/admin/access/users/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  invites: () => apiRequest<AccessInvite[]>('/admin/access/invites'),
  invite: (email: string) => apiRequest<{ message: string }>('/admin/access/invites', { method: 'POST', body: JSON.stringify({ email }) }),
  revokeInvite: (id: string) => apiRequest<void>(`/admin/access/invites/${id}`, { method: 'DELETE' }),
}
