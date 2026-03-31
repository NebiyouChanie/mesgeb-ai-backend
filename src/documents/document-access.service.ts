import { Injectable } from '@nestjs/common';

/**
 * Manages which roles may access which documents.
 *
 * Phase 8: in-memory implementation (data is lost on restart).
 * Phase 9: replace with MySQL-backed TypeORM implementation.
 */
@Injectable()
export class DocumentAccessService {
  // docId → set of roles that may access it
  private readonly accessMap = new Map<string, Set<string>>();
  private readonly publicDocs = new Set<string>();

  async setAccess(docId: string, allowedRoles: string[], isPublic: boolean): Promise<void> {
    if (isPublic) {
      this.publicDocs.add(docId);
    }
    this.accessMap.set(docId, new Set(allowedRoles));
  }

  async getAllowedFileIds(role: string): Promise<string[]> {
    const allowed: string[] = [];
    for (const [docId, roles] of this.accessMap) {
      if (roles.has(role) || this.publicDocs.has(docId)) {
        allowed.push(docId);
      }
    }
    return allowed;
  }
}
