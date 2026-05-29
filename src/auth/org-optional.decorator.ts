import { SetMetadata } from '@nestjs/common';

export const ORG_OPTIONAL_KEY = 'orgOptional';

/**
 * Marks a controller or route handler as not requiring an active organization.
 * The OrgMiddleware will skip the hard-block 403 for these routes.
 */
export const OrgOptional = () => SetMetadata(ORG_OPTIONAL_KEY, true);
