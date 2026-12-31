declare module '*manager/status/ui/merge.mjs' {
  type Credential = import('./api').Credential
  type Draft = { base: number; original: Credential[]; rows: Credential[] }
  type Change = { title: string; index?: number; key?: keyof Credential }
  export const fields: Record<keyof Credential, string>
  export const keys: (keyof Credential)[]
  export function same(a: Credential[], b: Credential[]): boolean
  export function compare(original: Credential[], rows: Credential[], remote: Credential[]): Change[]
  export function resolve(
    draft: Draft,
    current: import('./api').Config,
    change: Change,
    keep: boolean,
  ): Draft | undefined
}
