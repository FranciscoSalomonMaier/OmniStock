export type UserRole = 'ADMIN' | 'MANAGER' | 'STOCKIST' | 'BILLING' | 'SUPPORT' | 'VIEWER'
export interface User { id: string; name: string; email: string; role: UserRole; isActive: boolean; createdAt?: string; isPlatformAdmin?: boolean }
export interface AuthResponse { user: User; accessToken: string }
export interface LoginInput { email: string; password: string }
export interface RegisterInput extends LoginInput { name: string; inviteToken?: string }
export type RegistrationMode = 'invite' | 'approval' | 'open'
export interface RegistrationResponse { message: string; requiresEmailVerification: boolean; email: string }
