export enum RegistrationMode {
  /** Only people with an invitation can create an account. */
  INVITE = 'invite',
  /** Anyone can ask for an account, but it waits for an administrator. */
  APPROVAL = 'approval',
  /** Anyone can create an account and use the app right away. */
  OPEN = 'open',
}
