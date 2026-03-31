// This is the only auth type the rest of the application ever sees.
// It is completely provider-agnostic — no Clerk, no Keycloak, no JWT fields.
export interface AuthInfo {
  userId: string;
  role: string; // e.g. 'hr', 'sales', 'admin' — from Clerk user public_metadata
}
 
