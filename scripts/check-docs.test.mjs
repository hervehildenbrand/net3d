import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { checkDocs, slug } from './check-docs.mjs'

const REPO = 'https://github.com/hervehildenbrand/net3d'

function makeTree(t, files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'check-docs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  return dir
}

function baseFiles(overrides = {}) {
  return {
    'README.md': [
      '# net3d',
      '',
      '<img src="docs/images/world.png" alt="world" />',
      'See <a href="showcase/">showcase</a>, [wiki](' + REPO + '/wiki),',
      '[guide](' + REPO + '/wiki/Guide#setup), [file](' + REPO + '/blob/main/SECURITY.md),',
      'and [folder](' + REPO + '/tree/main/showcase).',
      '',
    ].join('\n'),
    'SECURITY.md': '# Security\n\nEmail [us](mailto:sec@example.com).\n',
    'docs/images/world.png': 'png',
    'showcase/README.md': '# Showcase\n\nSee [guide](../docs/wiki/Guide.md).\n',
    'docs/wiki/Home.md': [
      'Welcome. See [Guide](Guide.md#setup) and [repo](' + REPO + '/blob/main/README.md).',
      '',
      '## Overview',
      '',
      'Jump to [overview](#overview) or [web](https://example.com).',
      '',
    ].join('\n'),
    'docs/wiki/Guide.md': '## Setup\n\nRun it.\n',
    'docs/wiki/_Sidebar.md': '- [Home](Home.md)\n- [Guide](Guide.md)\n',
    ...overrides,
  }
}

test('slug_headingWithPunctuation_matchesGitHub', () => {
  assert.equal(slug('Live telemetry (optional)'), 'live-telemetry-optional')
  assert.equal(slug('`GET /api/v1/devices`'), 'get-apiv1devices')
  assert.equal(
    slug('World map alarms & blinking red down-link highlight'),
    'world-map-alarms--blinking-red-down-link-highlight',
  )
})

test('checkDocs_validTree_returnsNoProblem', (t) => {
  const root = makeTree(t, baseFiles())
  assert.deepEqual(checkDocs(root), [])
})

test('checkDocs_wikiLinkToMissingPage_reportsIt', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'docs/wiki/Guide.md': '## Setup\n\nSee [missing](Nope.md).\n',
    }),
  )
  const problems = checkDocs(root)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /Guide\.md/)
  assert.match(problems[0], /Nope\.md/)
})

test('checkDocs_wikiLinkWithUnknownAnchor_reportsIt', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'docs/wiki/Guide.md': '## Setup\n\nSee [bad](Home.md#nope).\n',
    }),
  )
  const problems = checkDocs(root)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /Guide\.md/)
  assert.match(problems[0], /Home\.md#nope/)
})

test('checkDocs_wikiRelativeLinkLeavingFolder_reportsIt', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'docs/wiki/Guide.md': '## Setup\n\nSee [sec](../../SECURITY.md).\n',
    }),
  )
  const problems = checkDocs(root)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /Guide\.md/)
  assert.match(problems[0], /\.\.\/\.\.\/SECURITY\.md/)
})

test('checkDocs_pageMissingFromSidebar_reportsIt', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'docs/wiki/Orphan.md': '## Alone\n\nNot listed.\n',
    }),
  )
  const problems = checkDocs(root)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /_Sidebar\.md/)
  assert.match(problems[0], /Orphan\.md/)
})

test('checkDocs_wikiPageWithTitleLine_reportsIt', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'docs/wiki/Guide.md': '# Title\n\n## Setup\n\nRun it.\n',
    }),
  )
  const problems = checkDocs(root)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /Guide\.md/)
  assert.match(problems[0], /# /)
})

test('checkDocs_readmeLinkToMissingFile_reportsIt', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'README.md': '# net3d\n\nSee [missing](docs/nope.md) and <img src="docs/nope.png" />.\n',
    }),
  )
  const problems = checkDocs(root)
  assert.equal(problems.length, 2)
  assert.match(problems[0], /docs\/nope\.md/)
  assert.match(problems[1], /docs\/nope\.png/)
})

test('checkDocs_repoUrlToMissingPath_reportsIt', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'README.md': [
        '# net3d',
        '',
        `[bad file](${REPO}/blob/main/nope.md)`,
        `[bad dir](${REPO}/tree/main/nope)`,
        `[bad wiki](${REPO}/wiki/Nope)`,
        `[bad anchor](${REPO}/wiki/Guide#missing)`,
        '',
      ].join('\n'),
    }),
  )
  const problems = checkDocs(root)
  assert.equal(problems.length, 4)
  assert.match(problems[0], /nope\.md/)
  assert.match(problems[1], /tree\/main\/nope/)
  assert.match(problems[2], /wiki\/Nope/)
  assert.match(problems[3], /wiki\/Guide#missing/)
})

test('checkDocs_linkInsideCodeFence_isIgnored', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'docs/wiki/Guide.md': [
        '## Setup',
        '',
        '```sh',
        '# shell comment that looks like a title line',
        'echo "[bad](Nope.md) <a href=\\"nope.md\\">"',
        '```',
        '',
        '~~~md',
        '# another fenced heading',
        '[also ignored](../../SECURITY.md)',
        '~~~',
        '',
      ].join('\n'),
    }),
  )
  assert.deepEqual(checkDocs(root), [])
})

test('checkDocs_duplicateHeading_secondAnchorGetsSuffix', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'docs/wiki/Home.md': '## Setup\n\nFirst.\n\n## Setup\n\nSecond.\n',
      'docs/wiki/Guide.md': '## Setup\n\nSee [first](Home.md#setup) and [second](Home.md#setup-1).\n',
    }),
  )
  assert.deepEqual(checkDocs(root), [])

  const badRoot = makeTree(
    t,
    baseFiles({
      'docs/wiki/Home.md': '## Setup\n\nFirst.\n\n## Setup\n\nSecond.\n',
      'docs/wiki/Guide.md': '## Setup\n\nSee [third](Home.md#setup-2).\n',
    }),
  )
  const problems = checkDocs(badRoot)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /Home\.md#setup-2/)
})

test('checkDocs_wikiSiblingLinkNonPlainSyntax_reportsIt', (t) => {
  const root = makeTree(
    t,
    baseFiles({
      'docs/wiki/Guide.md': [
        '## Setup',
        '',
        'See [titled](Home.md "Start"), [angled](<Home.md>), [padded]( Home.md ),',
        'and <a href="Home.md">html</a>.',
        '',
      ].join('\n'),
    }),
  )
  const problems = checkDocs(root)
  assert.equal(problems.length, 4)
  for (const p of problems) {
    assert.match(p, /Guide\.md/)
    assert.match(p, /plain \[text\]\(Page\.md\[#anchor\]\)/)
  }
})
