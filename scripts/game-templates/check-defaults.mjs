import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {configuredTemplates} from '../../apps/desktop/electron/gameTemplateDefaults.mjs'
import manifest from '../../modules/juggleGame/templates/manifest.json' with {type:'json'}

const expected=Number(process.argv[2])
assert.ok(Number.isSafeInteger(expected) && expected>0,'Pass expected remote count')
const root=await mkdtemp(join(tmpdir(),'template-check-'))
const network=globalThis.fetch
async function check(mode) {
  const cache=configuredTemplates(root,{JUGGLEWORK_GAME_TEMPLATE_LIBRARY_URL:process.env.JUGGLEWORK_GAME_TEMPLATE_LIBRARY_URL})
  const entries=await cache.catalog()
  assert.equal(entries.length,expected)
  assert.deepEqual(entries.filter(t=>!t.coverSha256).map(t=>t.id),[], 'Missing covers')
  const unique=new Set([...entries,...manifest.templates].map(t=>t.id))
  assert.equal(unique.size,expected+manifest.templates.length)
  for(let i=0;i<entries.length;i+=6) {
    await Promise.all(entries.slice(i,i+6).map(async ({id,version,coverSha256})=>{
      const {files}=await cache.resolve(id,version)
      assert.ok(files.has('index.html') && files.has('NOTICE.txt'),id)
      if(coverSha256) assert.match(await cache.cover(id,version),/^data:image\/webp;base64,/)
    }))
  }
  console.log(mode,entries.length,'packages',entries.filter(t=>t.coverSha256).length,'covers',unique.size,'unique')
  return entries
}
try {
  const online=await check('online')
  // Fetch reports network failures as TypeError, not generic application errors.
  globalThis.fetch=async()=>{throw new TypeError('fetch failed')}
  assert.deepEqual(await check('offline'),online)
} finally {
  globalThis.fetch=network
  await rm(root,{recursive:true,force:true})
}
