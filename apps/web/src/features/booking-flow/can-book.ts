import { loadAccess } from '@/features/access/access';
import { hasAnyRole } from '@/features/access/roles';
import { BOOKER_ROLES } from './book-model';

/**
 * Whether to offer "Book tests": to a signed-out visitor (the booking page asks them to sign in)
 * and to a Customer Admin or Requester; never to a lab member, Customer Finance or platform staff,
 * whom `createBooking` refuses.
 */
export async function canStartBooking(): Promise<boolean> {
  const access = await loadAccess();
  return access.kind !== 'ok' || hasAnyRole(access.user, BOOKER_ROLES);
}
