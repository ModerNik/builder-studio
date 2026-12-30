// builds/<build>/publish.json: the publish form, the build's page on the website and an unfinished upload.
// It is separate from project.json, which holds only the name and is written whole.
import { existsSync, readFileSync } from 'fs'
import { posix } from 'path'
import { z } from 'zod'
import { PublishedSchema, PublishFormSchema } from '@shared/api'
import { toolPath, writeAtomic } from '../workspace/paths'

/** The website's address. Only a development copy may use another one (BS_SITE_URL). */
export const website = { origin: 'https://builder-studio.modernik.dev' }

/** The form's texts, which people can also change on the website. */
const TextsSchema = PublishFormSchema.omit({ pictures: true, schematic: true })
export type Texts = z.infer<typeof TextsSchema>

// every part stands alone: a damaged or older file keeps what is still readable
const RecordSchema = z.object({
  origin: z.string(),
  form: PublishFormSchema.nullable().catch(null),
  site: PublishedSchema.extend({
    by: z.string().nullable().catch(null), // the username it was published with
    sent: TextsSchema.nullable().catch(null) // the texts as this app last saw them on the site
  })
    .nullable()
    .catch(null),
  draft: z.string().nullable().catch(null) // an upload that didn't finish; the site deletes it after 7 days
})
export type PublishRecord = Omit<z.infer<typeof RecordSchema>, 'origin'>

const file = (repo: string, build: string): string =>
  toolPath(repo, posix.join('builds', build, 'publish.json'))

export function readRecord(repo: string, build: string): PublishRecord {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file(repo, build), 'utf8'))
  } catch {
    raw = null // no file yet, or a damaged one
  }
  const { data } = RecordSchema.safeParse(raw)
  if (!data) return { form: null, site: null, draft: null }
  const { origin, form, site, draft } = data
  if (origin !== website.origin) return { form, site: null, draft: null }
  return { form, site: site && { ...site, url: siteAddress(site.url) }, draft }
}

export function writeRecord(repo: string, build: string, change: Partial<PublishRecord>): void {
  // a build archived during its upload has no folder to write to
  if (!existsSync(toolPath(repo, posix.join('builds', build)))) return
  const next = { origin: website.origin, ...readRecord(repo, build), ...change }
  writeAtomic(file(repo, build), JSON.stringify(next, null, 2) + '\n')
}

/** Only addresses on the website are ever opened, whatever the file or an answer says. */
export function siteAddress(url: string | null): string | null {
  if (!url || !URL.canParse(url, website.origin)) return null
  const full = new URL(url, website.origin)
  return full.origin === website.origin ? full.href : null
}

export function textsOf(form: Texts): Texts {
  const { title, description, category, style, tags, madeWithAi } = form
  return { title, description, category, style, tags, madeWithAi }
}

/** Takes over texts that were changed on the website since the app last saw them, and keeps the other fields. */
export function withSiteEdits<T extends Texts>(form: T, sent: Texts, site: Texts): T {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
  const changed = (Object.keys(sent) as (keyof Texts)[]).filter((k) => !same(sent[k], site[k]))
  return { ...form, ...Object.fromEntries(changed.map((k) => [k, site[k]])) }
}
