export type AccessStatus = 'PENDING' | 'APPROVED' | 'BLOCKED'
export interface AccessUser {
  id: string
  name: string
  email: string
  accessStatus: AccessStatus
  emailVerified: boolean
  isPlatformAdmin: boolean
  companies: string[]
  createdAt: string
}
export interface AccessInvite {
  id: string
  email: string
  expiresAt: string
  createdAt: string
}
