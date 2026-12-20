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
/** The three statuses every card always had. They can be deleted (and restored). */
export type BuiltInStatusKey = 'visited' | 'is_customer' | 'is_old_customer'

export const BUILT_IN_STATUS_LABELS: Record<BuiltInStatusKey, string> = {
  visited: 'Showed Goods',
  is_customer: 'Current Customer',
  is_old_customer: 'Old Customer',
}

export interface BuiltInStatusState {
  hidden: boolean
  /** Cards that had it switched on when it was deleted — used by Restore. */
  ids: string[]
  /** When this state was set; the newest wins across devices. */
  at: string
}

export interface CustomStatusList {
  statuses: CustomStatus[]
  deleted: string[]
  updated_at: string
  builtIns?: Partial<Record<BuiltInStatusKey, BuiltInStatusState>>
}

export const EMPTY_STATUS_LIST: CustomStatusList = { statuses: [], deleted: [], updated_at: '', builtIns: {} }
