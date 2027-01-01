import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = 'https://github.com/hervehildenbrand/net3d'
const WIKI_NAME_RE = /^[A-Z][A-Za-z0-9-]*\.md$/
const SIBLING_LINK_RE = /^([A-Za-z0-9_-]+\.md)(?:#(.*))?$/

// shortcut: GitHub's anchor rule for ASCII headings only, extend when a non-ASCII heading is linked
export function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, '')
    .replace(/ /g, '-')
}

function extractLinks(line) {
  const masked = line.replace(/``[^`]*``|`[^`]*`/g, '_')
  const targets = []

  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== '[') continue
    let depth = 1
    let j = i + 1
    while (j < masked.length && depth > 0) {
      if (masked[j] === '\\') {
        j += 2
        continue
      }
      if (masked[j] === '[') depth++
      else if (masked[j] === ']') depth--
      j++
    }
    if (depth !== 0 || masked[j] !== '(') continue
    let k = j + 1
    while (k < masked.length && masked[k] === ' ') k++
    let target = ''
    let plainMarkdown = false
    if (masked[k] === '<') {
      const end = masked.indexOf('>', k + 1)
      if (end === -1) continue
      target = masked.slice(k + 1, end)
    } else {
      let parens = 0
      const start = k
      while (k < masked.length) {
        const ch = masked[k]
        if (ch === '\\') {
          k += 2
          continue
        }
        if (ch === '(') parens++
        else if (ch === ')') {
          if (parens === 0) break
          parens--
        } else if (/\s/.test(ch) && parens === 0) {
          break
        }
        k++
      }
      target = masked.slice(start, k)
      plainMarkdown = start === j + 1 && masked[k] === ')'
    }
    targets.push({ target: target.trim(), plainMarkdown })
  }

  const htmlRe = /<(?:a\b[^>]*?\bhref|img\b[^>]*?\bsrc)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
  for (const m of masked.matchAll(htmlRe)) {
    targets.push({ target: (m[1] ?? m[2] ?? '').trim(), plainMarkdown: false })
  }

  return targets
}

function parseMarkdown(text) {
  const lines = text.split(/\r?\n/)
  const anchors = new Set()
  const counts = new Map()
  const links = []
  const h1Lines = []
  let fence = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineNo = i + 1

    if (fence) {
      const close = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/)
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
        fence = null
      }
      continue
    }

    const open = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (open) {
      const rest = line.slice(open[0].length)
      if (open[1][0] !== '`' || !rest.includes('`')) {
        fence = { char: open[1][0], len: open[1].length }
        continue
      }
    }

    if (line.startsWith('# ')) {
      h1Lines.push(lineNo)
    }

    const heading = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)
    if (heading) {
      const base = slug(heading[1])
      const n = counts.get(base) ?? 0
      counts.set(base, n + 1)
      anchors.add(n === 0 ? base : `${base}-${n}`)
    }

    for (const { target, plainMarkdown } of extractLinks(line)) {
      links.push({ line: lineNo, target, plainMarkdown })
    }
  }

  return { anchors, links, h1Lines }
}

function findShowcaseReadmes(root) {
  const base = path.join(root, 'showcase')
  if (!existsSync(base)) return []
  const found = []
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (
          entry.name.startsWith('.') ||
          entry.name === 'node_modules' ||
          entry.name === 'netbox' ||
          entry.name === '__pycache__'
        ) {
          continue
        }
        walk(path.join(dir, entry.name))
      } else if (entry.isFile() && entry.name === 'README.md') {
        found.push(path.join(dir, entry.name))
      }
    }
  }
  walk(base)
  return found.sort()
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function checkRepoUrl(root, wikiPages, relFile, line, target, problems) {
  for (const prefix of [`${REPO}/blob/main/`, `${REPO}/tree/main/`]) {
    if (target.startsWith(prefix)) {
      const rawPath = target.slice(prefix.length).split('#')[0].split('?')[0].replace(/\/+$/, '')
      const relPath = safeDecode(rawPath)
      const resolved = path.resolve(root, relPath)
      const inside = resolved === root || resolved.startsWith(`${root}${path.sep}`)
      if (!relPath || !inside || !existsSync(resolved)) {
        problems.push(`${relFile}:${line}: broken repository link ${target}`)
      }
      return
    }
  }

  if (target === `${REPO}/wiki` || target === `${REPO}/wiki/`) {
    return
  }

  if (target.startsWith(`${REPO}/wiki#`)) {
    const anchor = target.slice(`${REPO}/wiki#`.length)
    const home = wikiPages.get('Home.md')
    if (home && !home.anchors.has(anchor)) {
      problems.push(`${relFile}:${line}: unknown wiki anchor ${target}`)
    }
    return
  }

  if (target.startsWith(`${REPO}/wiki/`)) {
    const rest = target.slice(`${REPO}/wiki/`.length)
    const hash = rest.indexOf('#')
    const page = hash === -1 ? rest : rest.slice(0, hash)
    const anchor = hash === -1 ? undefined : rest.slice(hash + 1)
    const pageFile = `${page}.md`
    const parsed = wikiPages.get(pageFile)
    if (!parsed) {
      problems.push(`${relFile}:${line}: broken wiki link ${target}`)
    } else if (anchor !== undefined && !parsed.anchors.has(anchor)) {
      problems.push(`${relFile}:${line}: unknown wiki anchor ${target}`)
    }
  }
}

export function checkDocs(root) {
  const absRoot = path.resolve(root)
  const problems = []
  const wikiDir = path.join(absRoot, 'docs', 'wiki')
  const wikiPages = new Map()

  if (existsSync(wikiDir)) {
    const entries = readdirSync(wikiDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )
    for (const entry of entries) {
      const validName =
        entry.isFile() && (entry.name === '_Sidebar.md' || WIKI_NAME_RE.test(entry.name))
      if (!validName) {
        problems.push(`docs/wiki/${entry.name}: invalid wiki file name`)
      }
      if (entry.isFile() && entry.name.endsWith('.md')) {
        const text = readFileSync(path.join(wikiDir, entry.name), 'utf8')
        const parsed = parseMarkdown(text)
        wikiPages.set(entry.name, parsed)
        for (const lineNo of parsed.h1Lines) {
          problems.push(`docs/wiki/${entry.name}:${lineNo}: wiki page must not start with "# "`)
        }
      }
    }
  }

  if (!wikiPages.has('Home.md')) {
    problems.push('docs/wiki/Home.md: missing required wiki page')
  }
  if (!wikiPages.has('_Sidebar.md')) {
    problems.push('docs/wiki/_Sidebar.md: missing required wiki page')
  } else {
    const linked = new Set()
    for (const { target, plainMarkdown } of wikiPages.get('_Sidebar.md').links) {
      const m = plainMarkdown ? target.match(SIBLING_LINK_RE) : null
      if (m) linked.add(m[1])
    }
    for (const name of wikiPages.keys()) {
      if (name !== 'Home.md' && name !== '_Sidebar.md' && !linked.has(name)) {
        problems.push(`docs/wiki/_Sidebar.md: missing link to ${name}`)
      }
    }
  }

  // Rule 2 & Rule 3 on docs/wiki/*.md
  for (const [name, parsed] of wikiPages) {
    const relFile = `docs/wiki/${name}`
    for (const { line, target, plainMarkdown } of parsed.links) {
      if (/^https?:\/\//i.test(target)) {
        checkRepoUrl(absRoot, wikiPages, relFile, line, target, problems)
      } else if (/^mailto:/i.test(target)) {
        continue
      } else if (target.startsWith('#')) {
        const anchor = target.slice(1)
        if (!parsed.anchors.has(anchor)) {
          problems.push(`${relFile}:${line}: unknown anchor ${target}`)
        }
      } else {
        const m = target.match(SIBLING_LINK_RE)
        if (!m) {
          problems.push(`${relFile}:${line}: invalid wiki link ${target}`)
          continue
        }
        if (!plainMarkdown) {
          problems.push(
            `${relFile}:${line}: sibling wiki link must use plain [text](Page.md[#anchor]) syntax: ${target}`,
          )
          continue
        }
        const [, sibling, anchor] = m
        const dest = wikiPages.get(sibling)
        if (!dest) {
          problems.push(`${relFile}:${line}: broken wiki link ${target}`)
        } else if (anchor !== undefined && !dest.anchors.has(anchor)) {
          problems.push(`${relFile}:${line}: unknown anchor ${target}`)
        }
      }
    }
  }

  // Rule 1 & Rule 3 on repo markdown files
  const repoFiles = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md']
    .map((f) => path.join(absRoot, f))
    .filter((f) => existsSync(f))
    .concat(findShowcaseReadmes(absRoot))

  for (const absFile of repoFiles) {
    const relFile = path.relative(absRoot, absFile)
    const parsed = parseMarkdown(readFileSync(absFile, 'utf8'))
    for (const { line, target } of parsed.links) {
      if (/^https?:\/\//i.test(target)) {
        checkRepoUrl(absRoot, wikiPages, relFile, line, target, problems)
      } else if (/^mailto:/i.test(target) || target.startsWith('#')) {
        continue
      } else {
        const rawPath = target.split('#')[0].split('?')[0]
        const relPath = safeDecode(rawPath)
        const resolved = path.resolve(path.dirname(absFile), relPath)
        const inside = resolved === absRoot || resolved.startsWith(`${absRoot}${path.sep}`)
        if (!relPath || !inside || !existsSync(resolved)) {
          problems.push(`${relFile}:${line}: broken relative link ${target}`)
        }
      }
    }
  }

  return problems
}

const isMain =
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const problems = checkDocs(root)
  if (problems.length > 0) {
    for (const p of problems) console.error(p)
    process.exit(1)
  }
  console.log('docs ok')
}
