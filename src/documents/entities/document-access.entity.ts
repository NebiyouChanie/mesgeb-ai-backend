import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm';

// One row = one role can access one file.
// To grant cross-department access: INSERT one row.
// To revoke: DELETE that row.
// Public files skip this table entirely — accessible to all roles.
@Entity('document_access')
export class DocumentAccessEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  fileId: string;   // matches docId on Weaviate chunks

  @Column()
  role: string;     // e.g. 'hr', 'sales', 'admin'
}