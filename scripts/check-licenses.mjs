import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ALLOWED_LICENSES = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'Python-2.0',
])

const ROOT_NOTICES_FILE = 'THIRD_PARTY_NOTICES.md'
const GO_NOTICES_FILE = 'services/netstatex/THIRD_PARTY_NOTICES.md'
const GO_MODULE_DIR = 'services/netstatex'
const GO_LIST_TEMPLATE =
  '{{if .Module}}{{printf "%s\\t%s\\t%s" .Module.Path .Module.Version .Module.Dir}}{{end}}'
const GO_BUILD_ENV = {
  GOOS: 'linux',
  GOARCH: 'amd64',
  CGO_ENABLED: '0',
}

const LICENSE_FILE_RE =
  /^(?:(?:license|licence|copying)(?:[-_.](?:md|txt|rst|mit|bsd|bsd2|bsd3|apache|apache2|isc|0bsd|cc0|unlicense|gplv?\d*|lgplv?\d*|agplv?\d*|mplv?\d*|lesser|clause|only|or|later|proprietary|v?\d+))*|unlicense(?:[-_.](?:md|txt|rst))?)$/i
const DISALLOWED_LICENSE_TEXT_PATTERNS = [
  /\ball advertising materials mentioning features\b/,
  /\bused for good, not evil\b/,
  /\bgnu general public license\b/,
  /\bgnu lesser general public license\b/,
  /\bgnu library general public license\b/,
  /\bgnu affero general public license\b/,
  /\bmozilla public license\b/,
  /\bcreative commons attribution\b/,
  /\bbusiness source license\b/,
  /\bserver side public license\b/,
  /\belastic license\b/,
  /\bcommon development and distribution license\b/,
  /\beclipse public license\b/,
  /\bcommons clause\b/,
  /\bdo not use (?:this|the) software to\b/,
]
const NOTICE_FILE_RE = /^notice(?:\.(?:md|txt|rst))?$/i
const MAX_NOTICE_LINES = 8

function compareStrings(a, b) {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function sanitizeText(value) {
  return String(value ?? '')
    .replace(/\u2014/g, '-')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeCell(value) {
  return sanitizeText(value).replace(/\|/g, '\\|')
}

function unquoteYaml(raw) {
  const value = raw.trim()
  if (
    value.length >= 2 &&
    ((value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('"') && value.endsWith('"')))
  ) {
    return value.slice(1, -1)
  }
  return value
}

function tokenizeSpdx(expr) {
  const tokens = []
  let i = 0
  while (i < expr.length) {
    const ch = expr[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: ch, value: ch })
      i++
      continue
    }
    let j = i
    while (j < expr.length && !/[\s()]/.test(expr[j])) j++
    const word = expr.slice(i, j)
    if (word === 'OR' || word === 'AND') {
      tokens.push({ type: word, value: word })
    } else if (word === 'WITH') {
      tokens.push({ type: 'WITH', value: word })
    } else if (/^[A-Za-z0-9.+-]+$/.test(word)) {
      tokens.push({ type: 'ID', value: word })
    } else {
      return { error: `invalid token "${word}" in license expression "${expr}"` }
    }
    i = j
  }
  return { tokens }
}

export function evaluateLicenseExpression(expr) {
  if (typeof expr !== 'string' || expr.trim() === '') {
    return { allowed: false, reason: 'missing or empty license expression' }
  }
  const trimmed = expr.trim()
  const tokenized = tokenizeSpdx(trimmed)
  if (tokenized.error) {
    return { allowed: false, reason: tokenized.error }
  }
  const { tokens } = tokenized
  let pos = 0

  function parseOr() {
    let left = parseAnd()
    while (pos < tokens.length && tokens[pos].type === 'OR') {
      pos++
      const right = parseAnd()
      if (left.error) return left
      if (right.error) return right
      if (left.allowed || right.allowed) {
        left = { allowed: true }
      } else {
        left = { allowed: false, reason: `disallowed license "${trimmed}"` }
      }
    }
    return left
  }

  function parseAnd() {
    let left = parsePrimary()
    while (pos < tokens.length && tokens[pos].type === 'AND') {
      pos++
      const right = parsePrimary()
      if (left.error) return left
      if (right.error) return right
      if (!left.allowed) return left
      if (!right.allowed) return right
      left = { allowed: true }
    }
    return left
  }

  function parsePrimary() {
    const tok = tokens[pos]
    if (!tok) {
      return { allowed: false, error: `incomplete license expression "${trimmed}"` }
    }
    if (tok.type === '(') {
      pos++
      const inner = parseOr()
      if (inner.error) return inner
      if (!tokens[pos] || tokens[pos].type !== ')') {
        return { allowed: false, error: `unclosed parenthesis in "${trimmed}"` }
      }
      pos++
      return inner
    }
    if (tok.type !== 'ID') {
      return { allowed: false, error: `unexpected token "${tok.value}" in "${trimmed}"` }
    }
    pos++
    if (tokens[pos]?.type === 'WITH') {
      return {
        allowed: false,
        error: `license exceptions are not allowlisted in "${trimmed}"`,
      }
    }
    if (ALLOWED_LICENSES.has(tok.value)) {
      return { allowed: true }
    }
    return { allowed: false, reason: `disallowed license "${tok.value}"` }
  }

  const result = parseOr()
  if (result.error) {
    return { allowed: false, reason: result.error }
  }
  if (pos !== tokens.length) {
    return { allowed: false, reason: `unexpected token "${tokens[pos].value}" in "${trimmed}"` }
  }
  return result.allowed ? { allowed: true } : { allowed: false, reason: result.reason }
}

export function classifyLicenseText(text) {
  const normalized = sanitizeText(text).toLowerCase()
  if (!normalized) return 'UNKNOWN'

  if (/hippocratic license/.test(normalized)) {
    return /2\.1\b/.test(normalized) ? 'Hippocratic-2.1' : 'UNKNOWN'
  }

  for (const pattern of DISALLOWED_LICENSE_TEXT_PATTERNS) {
    if (pattern.test(normalized)) return 'UNKNOWN'
  }

  const matched = []

  if (
    /permission is hereby granted, free of charge, to any person obtaining a copy of this software/.test(
      normalized,
    )
  ) {
    matched.push('MIT')
  }

  if (
    /permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee is hereby granted/.test(
      normalized,
    )
  ) {
    if (
      /provided that the above copyright notice and this permission notice appear in all copies/.test(
        normalized,
      )
    ) {
      matched.push('ISC')
    } else if (!/\bprovided that\b/.test(normalized)) {
      matched.push('0BSD')
    }
  }

  if (
    /redistribution and use in source and binary forms, with or without modification, are permitted/.test(
      normalized,
    )
  ) {
    if (
      /neither the name of .+ nor the names of its contributors may be used to endorse or promote/.test(
        normalized,
      )
    ) {
      matched.push('BSD-3-Clause')
    } else if (/redistributions in binary form must reproduce/.test(normalized)) {
      matched.push('BSD-2-Clause')
    }
  }

  const isApacheFull =
    /apache license version 2\.0/.test(normalized) &&
    /terms and conditions for use, reproduction, and distribution/.test(normalized)
  const isApacheShortNotice =
    /licensed under the apache license, version 2\.0/.test(normalized) &&
    /you may not use this file except in compliance with the license/.test(normalized) &&
    /without warranties or conditions of any kind/.test(normalized) &&
    /https?:\/\/www\.apache\.org\/licenses\/license-2\.0/.test(normalized)
  if (isApacheFull || isApacheShortNotice) {
    matched.push('Apache-2.0')
  }

  if (/blue oak model license/.test(normalized) && /\b1\.0\.0\b/.test(normalized)) {
    matched.push('BlueOak-1.0.0')
  }

  if (
    /cc0 1\.0 universal/.test(normalized) ||
    (/creative commons/.test(normalized) && /cc0 1\.0/.test(normalized))
  ) {
    matched.push('CC0-1.0')
  }

  if (/this is free and unencumbered software released into the public domain/.test(normalized)) {
    matched.push('Unlicense')
  }

  if (/python software foundation license version 2/.test(normalized)) {
    matched.push('Python-2.0')
  }

  if (matched.length === 0) return 'UNKNOWN'
  if (matched.length === 1) return matched[0]
  return matched.join(' AND ')
}

function listMatchingFiles(dir, re) {
  if (!dir || !existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => re.test(name))
    .sort(compareStrings)
    .map((name) => path.join(dir, name))
    .filter((full) => statSync(full).isFile())
}

function formatAuthor(author) {
  if (!author) return ''
  const raw = typeof author === 'string' ? author : author.name
  if (typeof raw !== 'string') return ''
  return sanitizeText(raw.replace(/\s*<[^>]*>/g, '').replace(/\s*\([^)]*\)/g, ''))
}

const COPYRIGHT_BOILERPLATE_RE =
  /\b(?:above copyright|copyright (?:license|notice|holders?|owners?|law|staring|starting|claims?|protection|statement|in it)|grant of copyright|copyright,\s*patent|in no event shall)\b|\[yyyy\]|\[name of copyright owner\]/i

function isUsefulCopyrightLine(line) {
  if (!line || COPYRIGHT_BOILERPLATE_RE.test(line)) return false
  if (/^copyright\s*:?$/i.test(line) || /:$/.test(line)) return false
  if (
    /^(?:Copyright\b|COPYRIGHT\b|copyright(?:\s+(?:\(c\)|©))?\s+\d{4}\b|\(c\)\s*\d{4}|©\s*\d{4})/.test(
      line,
    )
  ) {
    return true
  }
  return /\bCopyright\s+(?:\(c\)\s*|©\s*)?(?:\d{4}\b|[A-Z])/.test(line)
}

export function extractNoticeSummary(dir, pkgJson = undefined) {
  const files = [
    ...listMatchingFiles(dir, LICENSE_FILE_RE),
    ...listMatchingFiles(dir, NOTICE_FILE_RE),
  ]
  const seen = new Set()
  const lines = []

  function pushLine(value) {
    const cleaned = sanitizeText(value)
    if (!cleaned || seen.has(cleaned)) return
    seen.add(cleaned)
    lines.push(cleaned)
  }

  for (const filePath of files) {
    const isNotice = NOTICE_FILE_RE.test(path.basename(filePath))
    const rawLines = readFileSync(filePath, 'utf8').split(/\r?\n/)
    for (let i = 0; i < rawLines.length; i++) {
      const cleaned = sanitizeText(rawLines[i].replace(/^\s*(?:#+|>|\*|\/\/)+\s*/, ''))
      if (isUsefulCopyrightLine(cleaned)) {
        pushLine(cleaned)
        continue
      }
      if (isNotice && /^this product includes software developed at\b/i.test(cleaned)) {
        let combined = cleaned
        if (/at$/i.test(cleaned) && i + 1 < rawLines.length) {
          const next = sanitizeText(rawLines[i + 1])
          if (next) {
            combined = `${cleaned} ${next}`
            i++
          }
        }
        pushLine(combined)
      }
    }
  }

  if (lines.length > 0) {
    return lines.slice(0, MAX_NOTICE_LINES).join('; ')
  }

  const author = formatAuthor(pkgJson?.author)
  if (author) return `Author: ${author}`
  return 'No copyright line found in package metadata.'
}

function toSnapshotKey(name, version) {
  const peerIdx = version.indexOf('(')
  const base = peerIdx === -1 ? version : version.slice(0, peerIdx)
  if (base.lastIndexOf('@') > 0) {
    return version
  }
  return `${name}@${version}`
}

function splitNameAndVersion(snapshotKey) {
  const peerIdx = snapshotKey.indexOf('(')
  const base = peerIdx === -1 ? snapshotKey : snapshotKey.slice(0, peerIdx)
  const atIdx = base.lastIndexOf('@')
  if (atIdx <= 0) {
    throw new Error(`Invalid snapshot key in pnpm-lock.yaml: "${snapshotKey}"`)
  }
  return {
    name: base.slice(0, atIdx),
    version: base.slice(atIdx + 1),
  }
}

export function parsePnpmLockfile(text) {
  const lines = text.split(/\r?\n/)
  const prodRoots = []
  const snapshots = new Map()

  let section = ''
  let depKind = ''
  let currentPkgName = ''
  let snapKey = ''
  let snapSub = ''

  for (const line of lines) {
    if (/^[A-Za-z]+:/.test(line)) {
      section = line.slice(0, line.indexOf(':'))
      depKind = ''
      currentPkgName = ''
      snapKey = ''
      snapSub = ''
      continue
    }

    if (section === 'importers') {
      const importerMatch = line.match(/^  (\S.*):$/)
      if (importerMatch) {
        depKind = ''
        currentPkgName = ''
        continue
      }
      const kindMatch = line.match(/^    (dependencies|optionalDependencies|devDependencies):$/)
      if (kindMatch) {
        depKind = kindMatch[1]
        currentPkgName = ''
        continue
      }
      if (depKind === 'dependencies' || depKind === 'optionalDependencies') {
        const nameMatch = line.match(/^      (\S.*?):\s*$/)
        if (nameMatch) {
          currentPkgName = unquoteYaml(nameMatch[1])
          continue
        }
        const versionMatch = line.match(/^        version:\s*(.+)$/)
        if (versionMatch && currentPkgName) {
          const version = unquoteYaml(versionMatch[1])
          if (!version.startsWith('link:')) {
            prodRoots.push(toSnapshotKey(currentPkgName, version))
          }
          currentPkgName = ''
        }
      }
      continue
    }

    if (section === 'snapshots') {
      const keyMatch = line.match(/^  (\S.*?):(?:\s*\{\})?$/)
      if (keyMatch) {
        snapKey = unquoteYaml(keyMatch[1])
        snapshots.set(snapKey, [])
        snapSub = ''
        continue
      }
      const subMatch = line.match(
        /^    (dependencies|optionalDependencies|transitivePeerDependencies):$/,
      )
      if (subMatch) {
        snapSub = subMatch[1]
        continue
      }
      if ((snapSub === 'dependencies' || snapSub === 'optionalDependencies') && snapKey) {
        const entryMatch = line.match(/^      (\S.*?):\s*(.+)$/)
        if (entryMatch) {
          const name = unquoteYaml(entryMatch[1])
          const version = unquoteYaml(entryMatch[2])
          if (!version.startsWith('link:')) {
            snapshots.get(snapKey).push(toSnapshotKey(name, version))
          }
        }
      }
    }
  }

  const visited = new Set()
  const stack = [...prodRoots]
  while (stack.length > 0) {
    const key = stack.pop()
    if (visited.has(key)) continue
    visited.add(key)
    if (!snapshots.has(key)) {
      throw new Error(`Missing snapshot entry in pnpm-lock.yaml: "${key}"`)
    }
    for (const depKey of snapshots.get(key)) stack.push(depKey)
  }

  const byPkgVersion = new Map()
  for (const key of visited) {
    const { name, version } = splitNameAndVersion(key)
    const id = `${name}@${version}`
    if (!byPkgVersion.has(id)) {
      byPkgVersion.set(id, { name, version })
    }
  }

  return [...byPkgVersion.values()].sort(
    (a, b) => compareStrings(a.name, b.name) || compareStrings(a.version, b.version),
  )
}

function findJsPackageDir(root, storeEntries, name, version) {
  const pnpmDir = path.join(root, 'node_modules', '.pnpm')
  const prefix = `${name.replaceAll('/', '+')}@${version}`
  for (const entry of storeEntries) {
    if (entry !== prefix && !entry.startsWith(`${prefix}_`)) continue
    const candidate = path.join(pnpmDir, entry, 'node_modules', name)
    if (existsSync(path.join(candidate, 'package.json'))) return candidate
  }

  const direct = path.join(root, 'node_modules', name)
  const directPkg = path.join(direct, 'package.json')
  if (existsSync(directPkg)) {
    const parsed = JSON.parse(readFileSync(directPkg, 'utf8'))
    if (parsed.version === version) return direct
  }

  return null
}

function readDeclaredLicense(pkgJson) {
  if (typeof pkgJson.license === 'string' && pkgJson.license.trim() !== '') {
    return pkgJson.license.trim()
  }
  if (pkgJson.license && typeof pkgJson.license === 'object' && typeof pkgJson.license.type === 'string') {
    const t = pkgJson.license.type.trim()
    if (t) return t
  }
  if (Array.isArray(pkgJson.licenses) && pkgJson.licenses.length > 0) {
    const types = pkgJson.licenses
      .map((entry) => (typeof entry === 'string' ? entry : entry?.type))
      .filter((entry) => typeof entry === 'string' && entry.trim() !== '')
      .map((entry) => entry.trim())
    if (types.length === 1) return types[0]
    if (types.length > 1) return types.join(' AND ')
  }
  return ''
}

function classifyDirLicense(dir) {
  const files = listMatchingFiles(dir, LICENSE_FILE_RE)
  if (files.length === 0) return 'UNKNOWN'
  const unique = new Set()
  for (const filePath of files) {
    const lic = classifyLicenseText(readFileSync(filePath, 'utf8'))
    if (!evaluateLicenseExpression(lic).allowed) {
      return lic
    }
    unique.add(lic)
  }
  return [...unique].sort(compareStrings).join(' AND ')
}

export function collectJsDependencies(root) {
  const lockPath = path.join(root, 'pnpm-lock.yaml')
  if (!existsSync(lockPath)) {
    throw new Error(`Missing pnpm-lock.yaml at ${lockPath}`)
  }
  const packages = parsePnpmLockfile(readFileSync(lockPath, 'utf8'))
  const pnpmDir = path.join(root, 'node_modules', '.pnpm')
  const storeEntries = existsSync(pnpmDir) ? readdirSync(pnpmDir).sort(compareStrings) : []

  return packages.map(({ name, version }) => {
    const pkgDir = findJsPackageDir(root, storeEntries, name, version)
    if (!pkgDir) {
      throw new Error(`Missing installed production package ${name}@${version}`)
    }
    const pkgJson = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
    const declared = readDeclaredLicense(pkgJson)
    const shouldFallback = !declared || /^SEE LICENSE IN\b/i.test(declared)
    const license = shouldFallback ? classifyDirLicense(pkgDir) : declared
    const notice = extractNoticeSummary(pkgDir, pkgJson)
    return { name, version, license, notice }
  })
}

function defaultRunGoList(args, options) {
  try {
    return execFileSync('go', args, options)
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw new Error('go is not on PATH; install Go or re-run with --no-go')
    }
    throw err
  }
}

export function collectGoDependencies(root, options = {}) {
  const runGoList = options.runGoList ?? defaultRunGoList
  const goDir = path.join(root, GO_MODULE_DIR)
  const output = runGoList(['list', '-deps', '-f', GO_LIST_TEMPLATE, './cmd/netstatex'], {
    cwd: goDir,
    encoding: 'utf8',
    env: { ...process.env, ...GO_BUILD_ENV },
  })

  const seen = new Map()
  for (const rawLine of String(output).split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const [modPath, version, modDir] = line.split('\t')
    if (!modPath || !version) continue
    const key = `${modPath}@${version}`
    if (seen.has(key)) continue
    const license = classifyDirLicense(modDir)
    const notice = extractNoticeSummary(modDir)
    seen.set(key, { name: modPath, version, license, notice })
  }

  return [...seen.values()].sort(
    (a, b) => compareStrings(a.name, b.name) || compareStrings(a.version, b.version),
  )
}

function extractSpdxIds(expressions) {
  const ids = new Set()
  for (const expr of expressions) {
    const tokenized = tokenizeSpdx(expr)
    if (tokenized.error) continue
    for (const tok of tokenized.tokens) {
      if (tok.type === 'ID' && ALLOWED_LICENSES.has(tok.value)) {
        ids.add(tok.value)
      }
    }
  }
  return [...ids].sort(compareStrings)
}

function renderSummaryLines(items) {
  const counts = new Map()
  for (const item of items) {
    counts.set(item.license, (counts.get(item.license) ?? 0) + 1)
  }
  const lines = [`- Total third-party runtime dependencies: ${items.length}`]
  for (const lic of [...counts.keys()].sort(compareStrings)) {
    lines.push(`- ${lic}: ${counts.get(lic)}`)
  }
  return lines
}

function renderDependencyTable(items) {
  const sorted = [...items].sort(
    (a, b) => compareStrings(a.name, b.name) || compareStrings(a.version, b.version),
  )
  const lines = [
    '| Package | Version | License | Copyright / Notice |',
    '| --- | --- | --- | --- |',
  ]
  for (const item of sorted) {
    lines.push(
      `| ${escapeCell(item.name)} | ${escapeCell(item.version)} | ${escapeCell(item.license)} | ${escapeCell(item.notice)} |`,
    )
  }
  return lines
}

export function renderNoticesMarkdown({ title, intro, jsPackages = null, goModules = null }) {
  const allItems = [...(jsPackages ?? []), ...(goModules ?? [])]
  const sections = [
    `# ${sanitizeText(title)}`,
    '',
    sanitizeText(intro),
    '',
    'Generated by `scripts/check-licenses.mjs`. Do not edit by hand.',
    'Run `node scripts/check-licenses.mjs --write` after changing dependencies.',
    '',
    '## Summary',
    '',
    ...renderSummaryLines(allItems),
  ]

  if (jsPackages !== null) {
    sections.push(
      '',
      '## JavaScript / TypeScript runtime dependencies',
      '',
      ...renderDependencyTable(jsPackages),
    )
  }

  if (goModules !== null) {
    sections.push(
      '',
      '## Go runtime modules (netstatex, linux/amd64)',
      '',
      ...renderDependencyTable(goModules),
    )
  }

  const spdxIds = extractSpdxIds(allItems.map((item) => item.license))
  if (spdxIds.length > 0) {
    sections.push('', '## License Reference', '')
    for (const id of spdxIds) {
      sections.push(`- ${id}: https://spdx.org/licenses/${id}.html`)
    }
  }

  return `${sections.join('\n').replace(/\u2014/g, '-')}\n`
}

function validateDependencies(label, items, problems) {
  for (const item of items) {
    const verdict = evaluateLicenseExpression(item.license)
    if (!verdict.allowed) {
      problems.push(`${label} ${item.name}@${item.version}: ${verdict.reason}`)
    }
  }
}

export function runLicenseCheck({ root, mode = 'check', noGo = false, runGoList } = {}) {
  const absRoot = path.resolve(root)
  const problems = []
  let jsPackages = []
  let goModules = null

  try {
    jsPackages = collectJsDependencies(absRoot)
    if (!noGo) {
      goModules = collectGoDependencies(absRoot, { runGoList })
    }
  } catch (err) {
    return {
      ok: false,
      exitCode: 1,
      problems: [err instanceof Error ? err.message : String(err)],
      jsPackages,
      goModules,
      outputs: [],
    }
  }

  validateDependencies('js', jsPackages, problems)
  if (goModules !== null) {
    validateDependencies('go', goModules, problems)
  }

  if (problems.length > 0) {
    return { ok: false, exitCode: 1, problems, jsPackages, goModules, outputs: [] }
  }

  const outputs = [
    {
      relPath: ROOT_NOTICES_FILE,
      content: renderNoticesMarkdown({
        title: 'Third-Party Notices',
        intro:
          goModules === null
            ? 'Runtime JavaScript and TypeScript dependencies for net3d.'
            : 'Runtime JavaScript, TypeScript, and Go dependencies for net3d and netstatex.',
        jsPackages,
        goModules,
      }),
    },
  ]

  if (goModules !== null) {
    outputs.push({
      relPath: GO_NOTICES_FILE,
      content: renderNoticesMarkdown({
        title: 'Third-Party Notices (netstatex)',
        intro:
          'Go runtime modules linked into netstatex for linux/amd64 with CGO_ENABLED=0.',
        goModules,
      }),
    })
  }

  if (mode === 'write') {
    for (const out of outputs) {
      const fullPath = path.join(absRoot, out.relPath)
      mkdirSync(path.dirname(fullPath), { recursive: true })
      writeFileSync(fullPath, out.content, 'utf8')
    }
    return { ok: true, exitCode: 0, problems: [], jsPackages, goModules, outputs }
  }

  for (const out of outputs) {
    const fullPath = path.join(absRoot, out.relPath)
    if (!existsSync(fullPath)) {
      problems.push(`${out.relPath}: missing notices file (run with --write)`)
      continue
    }
    const existing = readFileSync(fullPath, 'utf8')
    if (existing !== out.content) {
      problems.push(`${out.relPath}: out of date (run with --write)`)
    }
  }

  return {
    ok: problems.length === 0,
    exitCode: problems.length === 0 ? 0 : 1,
    problems,
    jsPackages,
    goModules,
    outputs,
  }
}

function parseCliArgs(argv) {
  let mode = null
  let noGo = false
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--write') {
      if (mode === 'check') {
        throw new Error('Cannot combine --write and --check')
      }
      mode = 'write'
    } else if (arg === '--check') {
      if (mode === 'write') {
        throw new Error('Cannot combine --write and --check')
      }
      mode = 'check'
    } else if (arg === '--no-go') {
      noGo = true
    } else if (arg === '--root') {
      const next = argv[i + 1]
      if (!next) {
        throw new Error('--root requires a directory path')
      }
      root = path.resolve(next)
      i++
    } else {
      throw new Error(`Unknown flag: ${arg}`)
    }
  }

  return { root, mode: mode ?? 'check', noGo }
}

const isMain =
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  let options
  try {
    options = parseCliArgs(process.argv.slice(2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }

  const result = runLicenseCheck(options)
  if (!result.ok) {
    for (const p of result.problems) console.error(p)
    process.exit(result.exitCode)
  }

  const goCount = result.goModules === null ? 'skipped' : result.goModules.length
  const verb = options.mode === 'write' ? 'wrote' : 'verified'
  console.log(`licenses ok (${verb}; js: ${result.jsPackages.length}, go: ${goCount})`)
}
