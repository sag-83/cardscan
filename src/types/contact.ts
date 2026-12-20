export interface ContactAddress {
  address: string
  city: string
  state: string
  zip: string
  country: string
}

export interface Contact {
  id: string
  name: string
  title: string
  company: string
  email: string
  /** Additional emails beyond the primary `email`, added manually via the "+" button. */
  extra_emails: string[]
  phone_mobile: string
  phone_work: string
  phone_fax: string
  /** Additional phone numbers beyond mobile/work/fax, added manually via the "+" button. */
  extra_phones: string[]
  website: string
  instagram: string
  /** Other platforms keyed by 'facebook' | 'tiktok' | 'pinterest' -> handle. */
  social_media: Record<string, string>
  /** Primary address — used by the Map action. */
  address: string
  city: string
  state: string
  zip: string
  country: string
  /** Non-primary addresses found on a multi-location card, each openable in Maps individually. */
  extra_addresses: ContactAddress[]
  area: string
  notes: string
  user_notes: string
  back_notes: string
  stars: number
  scanned_at: string
  front_image: string
  back_image: string
  front_image_url: string
  back_image_url: string
  /** Small (~280px) compressed copy of front_image_url, used for list-row thumbnails to cut egress. */
  front_thumb_url: string
  sent_to_sheets: boolean
  visited: boolean
  is_customer: boolean
  is_old_customer: boolean
  /** Ids of user-defined statuses switched on for this card (see CustomStatus). */
  custom_statuses?: string[]
  /**
   * Statuses removed from THIS card's Status list only (custom status ids or
   * 'visited' / 'is_customer' / 'is_old_customer'). Re-adding by name brings
   * the row back on this card.
   */
  hidden_statuses?: string[]
  /** Who scanned the card (profile initials, e.g. "AG" / "SG"). Missing = "AG" (all early cards). */
  scanned_by?: string
  followup_at?: string
  followup_note?: string
  created_at: string
  /** Set on every cloud save — used for multi-device sync. */
  updated_at?: string
}

export type Screen = 'scan' | 'contacts' | 'calls' | 'trips' | 'dashboard' | 'bulk' | 'settings'
