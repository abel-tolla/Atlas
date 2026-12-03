import { createCanvasAdapter } from '../canvas/adapter'
import { createIcalAdapter } from '../ical/adapter'
import type { Provider, ProviderAdapter } from './types'

/**
 * One adapter per provider. Google and Outlook share the iCal adapter,
 * because both connect with a published .ics link. Apple is not connected
 * yet: syncing an Apple account fails with "No sync adapter" and leaves
 * its events as they are.
 */
export const adapters: Partial<Record<Provider, ProviderAdapter>> = {
  canvas: createCanvasAdapter(),
  google: createIcalAdapter(),
  microsoft: createIcalAdapter(),
}
