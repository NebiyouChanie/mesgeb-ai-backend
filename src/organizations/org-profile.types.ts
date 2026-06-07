/**
 * Organization letterhead profile — read from OrganizationEntity fields.
 * Used by the renderer to build the branded header.
 */
export interface OrganizationProfile {
  logoImage?: Buffer;
  logoMaxWidth?: number | null;
  showOrgName?: boolean;
  showContacts?: boolean;
  nameAmharic?: string;
  nameEnglish?: string;
  address?: string;
  phone?: string;
  fax?: string;
  poBox?: string;
  email?: string;
  website?: string;
  swiftCode?: string;
  extraFields?: { label: string; value: string }[];
  brandColor?: string;
  headerLayout: 'logo-center-contacts-sides' | 'logo-left-contacts-right' | 'logo-left-only';
  calendarPreference?: string;
}
