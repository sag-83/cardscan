/** A user-defined status toggle shown under "Status" on every card. */
export interface CustomStatus {
  id: string
  label: string
  color: string
  created_at: string
}

/**
 * The shared list of custom statuses. `deleted` keeps ids that were removed so
 * a device that still has an old copy can't bring a deleted status back.
 */
export interface CustomStatusList {
  statuses: CustomStatus[]
  deleted: string[]
  updated_at: string
}

export const EMPTY_STATUS_LIST: CustomStatusList = { statuses: [], deleted: [], updated_at: '' }
